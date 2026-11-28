import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { exportScoreOwnerXml, importPortableScore, scoreLayoutView, projectFromLeaf } from '../../src/score/project.js';
import type { ScoreLayout } from '../../src/score/types.js';
import { parseMusicXml } from '../../src/score/xml.js';

const xml = '<score-partwise><part-list><score-part id="P"><part-name>Violin</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><direction id="group"><direction-type><words id="cue" enclosure="rectangle" default-x="5">Solo</words><words id="other">Solo</words></direction-type><direction-type><dynamics id="forte"><f/></dynamics></direction-type><offset>1</offset><sound tempo="96"><offset>2</offset></sound><listening><offset>3</offset></listening></direction><note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>';
const layout: ScoreLayout = {id:'desk',name:'Desk'};
const hidden = {...layout,hiddenWords:[{annotationId:'cue'}]};
const set = (layout:ScoreLayout) => ({type:'set-layout' as const,layout});
function words(xml:string) { return Array.from(parseMusicXml(xml,true).getElementsByTagName('words'),word=>word.textContent); }

test('two native verses round-trip with an independently hidden marking on the same project source', async () => {
  const attacks = ['C','D','E','F'].map((step,i) =>
    `<note id="n${i}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note>`).join('');
  const project = projectFromLeaf(importScoreDocument(xml.replace(/<note>.*?<\/note>/, attacks)
    .replace('<listening>', '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#cue"/><listening>')));
  const editor = await createScoreOwnerEditor(project), sourceId = project.sources[0]!.id;
  const ref = { sourceId, annotationId:'cue' };
  await editor.apply([set({...layout,hiddenWords:[ref]}),set({id:'second',name:'Second'})],0);
  const midi = await exportScoreMidi(editor.snapshot());
  const partMidi = await exportScoreMidi(editor.snapshot(),{layoutId:'desk'});
  const before = editor.documentView(sourceId).xml;
  const playbackSettings = (xml:string) => Array.from(parseMusicXml(xml,true).getElementsByTagName('sound'),sound =>
    [sound.getAttribute('tempo'),sound.getElementsByTagName('offset')[0]?.textContent]);
  const beforePlayback = playbackSettings(exportScoreOwnerXml(editor.snapshot()));
  await editor.apply([{ type:'flow-lyrics', target:{kind:'selection',noteIds:['n0','n1','n2','n3']},
    verses:[{verse:'1',text:'Ma-ry _ _'},{verse:'2',text:'山 河 _ _'}] }],1,{sourceId});
  const after = editor.snapshot(), native = editor.documentView(sourceId).xml;
  function verses(xml:string) {
    return Array.from(parseMusicXml(xml,true).getElementsByTagName('lyric'),lyric =>
      [lyric.getAttribute('number'),lyric.getElementsByTagName('text')[0]?.textContent,lyric.getElementsByTagName('extend')[0]?.getAttribute('type')]);
  }
  const expected = [['1','Ma',undefined],['2','山',undefined],['1','ry','start'],['2','河','start'],
    ['1',undefined,'continue'],['2',undefined,'continue'],['1',undefined,'stop'],['2',undefined,'stop']];
  assert.deepEqual(verses(native),expected);
  await editor.undo(2);
  assert.equal(editor.documentView(sourceId).xml,before);
  assert.deepEqual(editor.snapshot().layouts?.[0]?.hiddenWords,[ref]);
  await editor.redo(3);
  assert.equal(editor.documentView(sourceId).xml,native);
  for (const layoutId of [undefined,'desk','second']) {
    const bytes = Buffer.from(exportScoreOwnerXml(after,layoutId));
    for (const file of [importScoreFile(bytes,'voices.musicxml'),importScoreFile(compressMusicXml(bytes),'voices.mxl')]) {
      const body = parseMusicXml(file.xml,true), link = body.getElementsByTagName('link')[0]!;
      const cue = body.getElementById(link.getAttribute('xlink:href')!.slice(1));
      assert.equal(cue?.localName,'words');
      assert.deepEqual(words(file.xml),[layoutId === 'desk' ? '' : 'Solo','Solo']);
      assert.equal(cue!.textContent,layoutId === 'desk' ? '' : 'Solo');
      assert.deepEqual(playbackSettings(file.xml),beforePlayback);
      assert.deepEqual(verses(file.xml),expected);
      const reopened = importPortableScore(file);
      if (layoutId === undefined) {
        assert.ok(reopened.version === 3);
        assert.equal(reopened.sources[0]?.document.xml,native);
        assert.deepEqual(reopened.layouts?.[0]?.hiddenWords,[ref]);
        assert.deepEqual(await exportScoreMidi(reopened),midi);
      } else {
        assert.ok(reopened.version !== 3);
        assert.deepEqual(reopened.layouts?.map(l => l.hiddenWords),[undefined]);
      }
    }
  }
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:'desk'}),partMidi);
});

test('scaling a repeated lyric phrase keeps its printed part, verse owners, links and playback route', async () => {
  const noteIds = ['c','d','e','f'];
  const notes = ['C','D','E','F'].map((step,i) =>
    `<note id="${noteIds[i]}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note>`).join('');
  const leaf = importScoreDocument(xml.replace(/<note>.*?<\/note>/,notes)
    .replace('</score-part>', '<score-instrument id="lead"><instrument-name>Voice</instrument-name></score-instrument><midi-device id="lead" port="4"/><midi-instrument id="lead"><midi-channel>6</midi-channel><midi-program>53</midi-program></midi-instrument></score-part>')
    .replace('<listening>', '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#cue"/><listening>')
    .replace('</measure>', '<barline location="right"><repeat direction="backward"/></barline></measure>'));
  const project = projectFromLeaf(leaf), editor = await createScoreOwnerEditor(project);
  const sourceId = project.sources[0]!.id, ref = {sourceId,annotationId:'cue'};
  await editor.apply([set({...layout,hiddenWords:[ref]})],0);
  await editor.apply([{type:'flow-lyrics',target:{kind:'selection',noteIds},
    verses:[{verse:'1',text:'sing _ _ now'},{verse:'2',text:'山 _ _ 河'}]}],1,{sourceId});
  const before = editor.documentView(sourceId).xml;
  const lyricOwners = (xml:string) => Array.from(parseMusicXml(xml,true).getElementsByTagName('lyric'),lyric =>
    [lyric.getAttribute('id'),(lyric.parentNode as typeof lyric).getAttribute('id'),
      lyric.getAttribute('number'),lyric.textContent,lyric.getElementsByTagName('extend')[0]?.getAttribute('type')]);
  const lyrics = lyricOwners(before);
  assert.deepEqual(lyrics.map(([,note,verse,,extend]) => [note,verse,extend]),noteIds.flatMap((id,i) =>
    ['1','2'].map(verse => [id,verse,['start','continue','stop',undefined][i]])));
  const midi = async () => {
    const smf = parseMidiPerformance(await exportScoreMidi(editor.snapshot(),{layoutId:'desk'}));
    return performanceNotes(smf).map(n => [n.startTick / smf.ticksPerQuarterNote, n.endTick / smf.ticksPerQuarterNote,
      n.pitch, n.port, n.channel, n.velocity, n.releaseVelocity]);
  };
  const original = await midi();
  assert.deepEqual(original.map(n => n.slice(0,5)),[0,4].flatMap(at =>
    [60,62,64,65].map((pitch,i) => [at+i,at+i+1,pitch,3,6])));
  await editor.apply([{type:'scale-rhythm',noteIds,factor:'half'}],2,{sourceId});
  const scaled = editor.documentView(sourceId).xml;
  assert.deepEqual(lyricOwners(scaled),lyrics);
  const printed = editor.documentView(undefined,undefined,'desk');
  assert.deepEqual(printed.layoutWords?.hidden.map(item => item.ref),[ref]);
  const printedDoc = parseMusicXml(printed.xml,true);
  for (const link of Array.from(printedDoc.getElementsByTagName('link'))) {
    const target = printedDoc.getElementById(link.getAttribute('xlink:href')!.slice(1))!;
    assert.equal(target.localName,'words'); assert.equal(target.textContent,'');
  }
  assert.ok(printedDoc.getElementsByTagName('link').length > 0);
  assert.deepEqual(words(editor.documentView(sourceId).xml),['Solo','Solo']);
  const expected = original.map(([start,end,...performance]) => {
    const visit = start! >= 4 ? 4 : 0;
    return [visit + (start!-visit)/2,visit + (end!-visit)/2,...performance];
  });
  assert.deepEqual(await midi(),expected);
  await editor.undo(3); assert.equal(editor.documentView(sourceId).xml,before); assert.deepEqual(await midi(),original);
  await editor.redo(4); assert.equal(editor.documentView(sourceId).xml,scaled); assert.deepEqual(await midi(),expected);
});

test('a layout hides only the selected word and preserves direction timing, source, sibling layouts and playback',async()=>{
  const leaf=importScoreDocument(xml), editor=await createScoreOwnerEditor(leaf);
  await editor.apply([set(layout),set({id:'second',name:'Second'})],0);
  const midi=await exportScoreMidi(editor.snapshot(),{layoutId:'desk'});
  await editor.apply([set(hidden)],1);
  const owner=editor.snapshot();
  assert.deepEqual(words(scoreLayoutView(owner,'desk').xml),['','Solo']);
  assert.deepEqual(words(scoreLayoutView(owner,'second').xml),['Solo','Solo']);
  assert.deepEqual(words(scoreLayoutView(owner).xml),['Solo','Solo']);
  const direction=parseMusicXml(scoreLayoutView(owner,'desk').xml).getElementById('group')!;
  assert.deepEqual(Array.from(direction.getElementsByTagName('offset'),e=>e.textContent),['1','2','3']);
  assert.equal(direction.getElementsByTagName('sound')[0]!.getAttribute('tempo'),'96');
  assert.equal(direction.getElementsByTagName('f').length,1);
  assert.equal(direction.getElementsByTagName('words')[0]!.getAttribute('enclosure'),'rectangle');
  assert.deepEqual(await exportScoreMidi(owner,{layoutId:'desk'}),midi);
  assert.ok(owner.version!==3); assert.equal(owner.xml,leaf.xml);
  const reopen = (id?:string) => importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(owner,id))),'score.mxl'));
  assert.deepEqual(reopen().layouts,owner.layouts); assert.deepEqual(reopen('desk').layouts,[layout]);
  const whole=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)));
  assert.deepEqual(whole.layouts,owner.layouts);
  const part=importPortableScore(importScoreDocument(exportScoreOwnerXml(owner,'desk')));
  assert.deepEqual(part.layouts,[layout]); assert.ok(part.version!==3); assert.deepEqual(words(part.xml),['','Solo']);
  await editor.apply([set(hidden)],2); assert.equal(editor.snapshot().revision,2);
  await editor.undo(2); assert.deepEqual(words(editor.documentView(undefined,undefined,'desk').xml),['Solo','Solo']);
  await editor.redo(3); assert.deepEqual(words(editor.documentView(undefined,undefined,'desk').xml),['','Solo']);
});

test('layout references follow native deletion and promotion, with separate identities for the same word ID in two sources',async()=>{
  const leaf=importScoreDocument(xml), editor=await createScoreOwnerEditor(leaf);
  await editor.apply([set(hidden)],0);
  const lay=()=>editor.snapshot().layouts![0]!;
  await editor.apply([{type:'delete-annotation',annotationId:'cue'}],1);
  assert.deepEqual(lay(),layout);
  await editor.undo(2); assert.deepEqual(lay(),hidden);
  await editor.append(leaf,3,async()=>{});
  const project=editor.snapshot(); assert.ok(project.version===3);
  const sourceId=project.sources[0]!.id, ref={sourceId,annotationId:'cue'};
  assert.deepEqual(lay().hiddenWords,[ref]);
  assert.equal(project.sources[0]!.document.layouts?.some(item=>item.hiddenWords),false);
  const view=()=>editor.documentView(undefined,undefined,'desk');
  assert.deepEqual(words(view().xml),['','Solo','Solo','Solo']);
  const {hidden:recovery,visible}=view().layoutWords!;
  assert.deepEqual(recovery.map(w=>[w.ref,w.text,w.partName,w.displayIds.length]),[[ref,'Solo','Violin',1]]);
  assert.deepEqual(Object.values(visible!).filter(w=>w.annotationId==='cue'),[{sourceId:project.sources[1]!.id,annotationId:'cue'}]);
  assert.deepEqual(words(editor.documentView(sourceId).xml),['Solo','Solo']);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(project))).layouts,project.layouts);
  await editor.apply([{type:'update-annotation',annotationId:'cue',change:{kind:'words',text:'Divisi'}}],4,{sourceId});
  assert.equal(view().layoutWords!.hidden[0]!.text,'Divisi');
  await editor.apply([set(layout)],5);
  assert.deepEqual(words(view().xml),['Divisi','Solo','Solo','Solo']);
  await editor.undo(6);
  await editor.apply([{type:'delete-direction',directionId:'group'}],7,{sourceId});
  assert.deepEqual(lay(),layout);
  await editor.undo(8); assert.deepEqual(lay().hiddenWords,[ref]);
});

test('repeated native words stay hidden through placement, crop and reorder and remain recoverable offscreen',async()=>{
  const leaf=importScoreDocument(xml.replace('</measure></part>', '</measure><measure number="2"><note><rest measure="yes"/><duration>16</duration></note></measure></part>'));
  const project=projectFromLeaf(leaf,{playback:{current:{sourceStart:'0',sourceEnd:'8',repeatFrom:'0',playLength:'16'}}});
  const first=project.occurrences[0]!, editor=await createScoreOwnerEditor(project);
  const ref={sourceId:first.sourceId,annotationId:'cue'};
  await editor.apply([{type:'place-occurrence',sourceId:first.sourceId,laneId:first.id,at:'20'}],0);
  await editor.apply([set({...layout,hiddenWords:[ref]})],1);
  const recovery=()=>editor.documentView(undefined,undefined,'desk').layoutWords!.hidden[0]!;
  assert.equal(recovery().displayIds.length,3);
  await editor.apply([{type:'move-occurrence',occurrenceId:first.id,at:'40'}],2);
  assert.equal(recovery().displayIds.length,3);
  await editor.apply(editor.occurrences!.map(o=>({type:'set-occurrence-window' as const,occurrenceId:o.id,sourceStart:'4',sourceEnd:'8'})),3);
  assert.deepEqual(recovery().displayIds,[]);
  assert.deepEqual([recovery().text,recovery().measureIndex,recovery().offset],['Solo',0,'1/4']);
  await editor.apply([set(layout)],4);
  await editor.apply([{type:'set-occurrence-window',occurrenceId:first.id,sourceStart:null,sourceEnd:null}],5);
  assert.equal(words(editor.documentView(undefined,undefined,'desk').xml).filter(text=>text==='Solo').length,2);
});

test('rejects ambiguous, navigation and out-of-scope words without changing the revision',async()=>{
  const leaf=importScoreDocument(xml.replace('<words id="other">','<words id="cue">').replace('<offset>1</offset>', '<direction-type><words id="nav">D.C.</words></direction-type><offset>1</offset>').replace('<sound tempo="96">','<sound dacapo="yes" tempo="96">'));
  const editor=await createScoreOwnerEditor(leaf);
  for (const annotationId of ['cue','nav','forte','missing'])
    await assert.rejects(editor.apply([set(layout),set({...layout,hiddenWords:[{annotationId}]})],0));
  await assert.rejects(editor.apply([set({...hidden,id:'full-score'})],0));
  await assert.rejects(editor.apply([set({...layout,hiddenWords:[{sourceId:'foreign',annotationId:'cue'}]})],0));
  await assert.rejects(editor.apply([set({...layout,hiddenWords:[{annotationId:'cue'},{annotationId:'cue'}]})],0));
  await assert.rejects(editor.apply([set(layout)],1)); assert.equal(editor.snapshot().revision,0);
  const collision=await createScoreOwnerEditor(importScoreDocument(xml.replace('<listening>','<listening><alias xmlns="urn:editor" xml:id="cue"/>')));
  await assert.rejects(collision.apply([set(hidden)],0));
  const project=projectFromLeaf(importScoreDocument(xml));
  const owner=await createScoreOwnerEditor(project), sourceId=project.sources[0]!.id;
  for (const ref of [{annotationId:'cue'},{sourceId:'unknown',annotationId:'cue'}])
    await assert.rejects(owner.apply([set({...layout,hiddenWords:[ref]})],0));
  await assert.rejects(owner.apply([set({...layout,hiddenWords:[{sourceId,annotationId:'cue'}]})],0,{sourceId}));
  assert.equal(owner.snapshot().layouts,undefined);
});

test('hiding a word precedes global-direction equivalence and leaves independent addresses and foreign payload intact',async()=>{
  const extra='<score-part id="Q"><part-name>Flute</part-name></score-part>';
  const part='<part id="Q"><measure number="1"><direction system="also-top"><direction-type><words id="carried">Solo</words></direction-type></direction><note><rest measure="yes"/><duration>4</duration></note></measure></part>';
  const body=xml.replace('</part-list>',extra+'</part-list>').replace('</score-partwise>',part+'</score-partwise>')
    .replace('>Solo</words><words id="other">Solo</words>', '>Solo<ext:comment xmlns:ext="urn:editor">payload</ext:comment></words><words id="other">Remain</words>')
    .replace('<direction id="group">','<direction id="group" system="also-top">').replace('<offset>1</offset>','<offset>0</offset>')
    .replace('<listening>', '<listening><extension xmlns="urn:editor" startid="cue"/>');
  const editor=await createScoreOwnerEditor(importScoreDocument(body));
  await editor.apply([set({...layout,partIds:['P']})],0);
  assert.equal(parseMusicXml(editor.documentView(undefined,undefined,'desk').xml).getElementById('carried'),null);
  await editor.apply([set({...hidden,partIds:['P']})],1);
  const printed=parseMusicXml(editor.documentView(undefined,undefined,'desk').xml);
  assert.equal(printed.getElementById('carried')!.textContent,'Solo');
  const ref=printed.getElementsByTagNameNS('urn:editor','extension')[0]!.getAttribute('startid')!;
  assert.equal(printed.getElementById(ref)!.localName,'words');
  assert.equal(printed.getElementById('cue')!.getElementsByTagNameNS('urn:editor','comment')[0]!.textContent,'payload');
});

test('empty global words retain their individual addresses after equivalence, MusicXML and MXL reopen',async()=>{
  const direction=(id:string,text:string)=>'<direction system="also-top"><direction-type><words id="'+id+'">'+text+'</words></direction-type></direction>';
  const part=(id:string,contents:string)=>'<part id="'+id+'"><measure number="1"><attributes><divisions>1</divisions></attributes>'+contents+'<note><rest/><duration>4</duration></note></measure></part>';
  const body='<score-partwise xmlns:xlink="http://www.w3.org/1999/xlink"><part-list><score-part id="P"><part-name>P</part-name></score-part><score-part id="Q"><part-name>Q</part-name></score-part></part-list>'+
    part('P',direction('a','Espressivo')+'<link xlink:href="#b"/>')+part('Q',direction('b','Solo'))+'</score-partwise>';
  const editor=await createScoreOwnerEditor(importScoreDocument(body)), first={...layout,partIds:['P']};
  await editor.apply([set(first)],0);
  const midi=await exportScoreMidi(editor.snapshot(),{layoutId:first.id});
  await editor.apply([set({...first,hiddenWords:[{annotationId:'a'},{annotationId:'b'}]})],1);
  const printed=exportScoreOwnerXml(editor.snapshot(),first.id), bytes=Buffer.from(printed);
  for (const output of [editor.documentView(undefined,undefined,first.id),importScoreFile(bytes,'part.musicxml'),importScoreFile(compressMusicXml(bytes),'part.mxl')]) {
    const doc=parseMusicXml(output.xml,true), address=doc.getElementsByTagName('link')[0]!.getAttribute('xlink:href')!;
    assert.equal(address,'#b');assert.equal(doc.getElementById(address.slice(1))?.tagName,'words');
    assert.deepEqual(words(output.xml),['','']);
  }
  assert.deepEqual(await exportScoreMidi(editor.snapshot(),{layoutId:first.id}),midi);
});
