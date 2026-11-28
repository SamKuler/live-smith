import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { appendScoreSource } from '../../src/score/project.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import { lyricExtensions } from '../../src/score/lyric-relations.js';
import { indexMusicXml } from '../../src/score/index.js';
import type { LyricFlowEdit, ScoreDocument } from '../../src/score/types.js';

const pos = {partId:'P',measureIndex:0,offset:'0',staff:1,voice:'S'};
const voice: LyricFlowEdit['target'] = {kind:'voice',position:pos};
const select = (...noteIds:string[]): LyricFlowEdit['target'] => ({kind:'selection',noteIds});
const flow = (text:string,target: LyricFlowEdit['target'] = voice, verse='1'): LyricFlowEdit => ({type:'flow-lyrics',target,verses:[{verse,text}]});
const score = (...bars:string[]) => importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Choir</part-name></score-part></part-list><part id="P">'+bars.map((b,i)=>'<measure number="'+(i+1)+'">'+(i?'':'<attributes><divisions>1</divisions><staves>2</staves></attributes>')+b+'</measure>').join('')+'</part></score-partwise>');
const note = (id:string,marks='',before='',staff=1,voice='S',tie='') => `<note id="${id}">${before}<pitch><step>C</step><octave>4</octave></pitch><duration>1</duration>${tie?'<tie type="'+tie+'"/>':''}<voice>${voice}</voice><type>quarter</type><staff>${staff}</staff>${marks}</note>`;
const lyric = (text:string,extend='',verse='1') => `<lyric number="${verse}">${text?'<syllabic>single</syllabic><text>'+text+'</text>':''}${extend?'<extend type="'+extend+'"/>':''}</lyric>`;
const back = (duration:number) => '<backup><duration>'+duration+'</duration></backup>';
const values = (d:Pick<ScoreDocument,'xml'>) => inspectScoreDocument(d).annotations.filter(a=>a.kind==='lyric').map(l=>[l.noteId,l.verse,l.runs[0]?.text,l.syllabics[0]?.value,l.extend]);

test('a lyric replacement names the local beat under the declaration active at the edited attack', async () => {
  const time = (groups:string) => '<attributes><time number="2">'+groups+'</time></attributes>';
  const meter = (beats:number,unit:number) => '<beats>'+beats+'</beats><beat-type>'+unit+'</beat-type>';
  const lower = (id:string) => note(id,lyric('old'),'',2);
  const leaf = score(time(meter(6,8))+lower('first')+lower('second')+time(meter(3,4))+lower('third')
    +time(meter(2,4)+meter(3,8))+lower('mixed')+time('<senza-misura/>')+lower('free'));
  const editor = await createScoreEditor(leaf);
  for (const [id,beat] of [['second','Beat 3 (1/8)'],['third','Beat 3 (1/4)'],['mixed','Quarter beat 4'],['free','Quarter beat 5']] as const) {
    await assert.rejects(editor.apply([flow('new',select(id))],0), (reason:Error) => reason.message.includes('Measure 1 · '+beat));
  }
  assert.equal(editor.snapshot().xml,leaf.xml); assert.equal(editor.canUndo,false);
});

test('two verses follow written attacks, with chord heads, a tied ending across a bar and a single history step',async()=>{
  const d=score(note('a')+note('tone','','<chord/>')+note('b')+back(2)+note('lower','','',2)+note('other','','',2,'T'),note('c','','',1,'S','start'),note('d','','',1,'S','stop')+note('e'));
  const editor=await createScoreEditor(d);
  const edit=flow('Ma-ry _',select('d','b','tone')); edit.verses.push({verse:'乙',text:'明 月'});
  const first=(await editor.apply([edit],0)).document;
  assert.deepEqual(values(first),[['a','1','Ma','begin',null],['a','乙','明','single',null],['b','1','ry','end','start'],['b','乙','月','single',null],['c','1',undefined,undefined,'continue'],['d','1',undefined,undefined,'stop']]);
  const xml=parseMusicXml(first.xml);
  assert.deepEqual(childElements(child(xml.getElementById('b')!,'lyric')!).map(e=>e.localName),['syllabic','text','extend']);
  assert.deepEqual(childElements(child(xml.getElementById('c')!,'lyric')!).map(e=>e.localName),['extend']);
  assert.deepEqual((await editor.apply([{...edit,target:select('a','c','b')}],1)).document,first);
  assert.equal((await editor.undo(1)).xml,d.xml); assert.equal(editor.canUndo,false); assert.equal((await editor.redo(2)).xml,first.xml);
  await assert.rejects(editor.apply([edit],1),/revision/);
  await assert.rejects(editor.apply([flow('新',select('a','lower'))],3),/one staff/);
});

test('a mixed written chord has one attack and its sustained member owns a terminal lyric stop',async()=>{
  const original=score(note('a')+note('b','','',1,'S','start')+note('cont','','',1,'S','stop')+note('newHead','','<chord/>').replace('<step>C','<step>E')+note('d'));
  const editor=await createScoreEditor(original);
  for (const id of ['cont','newHead']) {
    const other=await createScoreEditor(original);
    assert.deepEqual(values((await other.apply([flow('one',select(id))],0)).document).map(l=>l[0]),['newHead']);
  }
  await assert.rejects(editor.apply([flow('one two',select('cont','newHead'))],0),/no attack for “two”/);
  await assert.rejects(editor.apply([flow('la _',select('a','b'))],0),/Measure 1 · Quarter beat 3: select the attack/);
  await assert.rejects(editor.apply([flow('la _ next')],0),/tied ending overlaps/);
  assert.deepEqual(editor.snapshot(),original);
  const edit=flow('la _',select('newHead','b','a'));
  const first=(await editor.apply([edit],0)).document;
  assert.deepEqual(values(first).map(l=>[l[0],l[4]]),[['a','start'],['b','continue'],['cont','stop']]);
  assert.deepEqual((await editor.apply([flow('la _')],1)).document,first);
  const stopId=child(parseMusicXml(first.xml).getElementById('cont')!,'lyric')!.getAttribute('id');
  const replaced=(await editor.apply([{...flow('a b c'),conflicts:'replace'}],1)).document;
  assert.equal(child(parseMusicXml(replaced.xml).getElementById('newHead')!,'lyric')!.getAttribute('id'),stopId);
  assert.deepEqual(values(replaced).map(l=>[l[0],l[2]]),[['a','a'],['b','b'],['newHead','c']]);
  assert.equal((await editor.undo(2)).xml,first.xml);
  assert.equal((await editor.undo(3)).xml,original.xml);
});
test('a copied lyric extension retains all three physical owners when replacing lyrics on a different sustained chord member',async()=>{
  const old = (id:string) => `<lyric number="1" id="${id}"><syllabic>single</syllabic><text>old</text></lyric>`;
  function sustainedE(id:string, edges:string[], chord:boolean, mark:string) {
    return note(id,mark,chord?'<chord/>':'').replace('<step>C','<step>E')
      .replace('<voice>',edges.map(edge=>`<tie type="${edge}"/>`).join('')+'<voice>');
  }
  const music = note('a').replace('<step>C','<step>D') + sustainedE('ea',['start'],true,old('word-start')) +
    note('cAttack','','',1,'S','start') + sustainedE('eb',['stop','start'],true,old('word-middle')) +
    note('cTail','','',1,'S','stop') + sustainedE('ec',['stop','start'],true,old('word-end'));
  const blank='<note><rest/><duration>4</duration><voice>S</voice></note>';
  const source = (mark='') => score(music+sustainedE('ed',['stop'],false,mark),blank);
  const initial=source(), editor=await createScoreEditor(initial), command={...flow('la _',select('a','cAttack')),conflicts:'replace' as const};
  const written=(await editor.apply([command],0)).document;
  const owners=['a','cAttack','cTail'], xml=parseMusicXml(written.xml);
  assert.deepEqual(owners.map(id=>child(xml.getElementById(id)!,'lyric')?.getAttribute('id')),['word-start','word-middle','word-end']);
  assert.deepEqual((await editor.apply([command],1)).document,written);
  const copied=await editor.apply([{type:'transform-events',mode:'copy',noteIds:owners,anchorNoteId:'a',target:{partId:'P',measureIndex:1,offset:'0'}}],1);
  assert.deepEqual(values(copied.document).filter(v=>copied.selection.includes(v[0]!)).map(v=>[v[2],v[4]]),[['la','start'],[undefined,'continue'],[undefined,'stop']]);
  assert.equal((await editor.undo(2)).xml,written.xml); assert.equal((await editor.undo(3)).xml,initial.xml);
  assert.equal((await editor.redo(4)).xml,written.xml);
  const linked=source('<footnote><v:link xmlns:v="urn:vendor" href="#word-end"/></footnote>'), guarded=await createScoreEditor(linked);
  await assert.rejects(guarded.apply([command],0),/individual annotation/); assert.deepEqual(guarded.snapshot(),linked); assert.equal(guarded.canUndo,false);
});
test('the native written order protects complete lyrics on skipped cue and grace notes',async()=>{
  const word=(text:string,syllable:string)=>lyric(text).replace('single',syllable);
  for(const kind of ['<cue/>','<grace/>']) {
    const middle=note('middle',word('old','middle'),kind);
    const hidden=kind==='<grace/>'?middle.replace('<duration>1</duration>',''):middle;
    const initial=score(note('a',word('an','begin'))+hidden+note('b',word('swer','end')));
    const e=await createScoreEditor(initial);
    await assert.rejects(e.apply([{...flow('new words'),conflicts:'replace'}],0),/complete lyric word/);
    assert.deepEqual(e.snapshot(),initial);
    const second: ScoreDocument=(await e.apply([flow('新 词',voice,'2')],0)).document;
    assert.deepEqual(values(second).filter(l=>l[1]==='1'),values(initial));
  }
  const initial=score(note('cue0',lyric('a','start'),'<cue/>')+note('b')+note('cue1',lyric('','stop'),'<cue/>'));
  const e=await createScoreEditor(initial);
  for(const conflicts of ['preserve','replace'] as const)
    await assert.rejects(e.apply([{...flow('new',select('b')),conflicts}],0),/complete lyric word/);
  assert.deepEqual(e.snapshot(),initial);
});
test('gaps and rests can separate ordinary syllables, while an extension requires every intervening attack',async()=>{
  const d=score(note('a')+note('b')+'<note><rest/><duration>1</duration><voice>S</voice></note>'+note('c')+note('d','', '<cue/>')+note('e'));
  const e=await createScoreEditor(d);
  for(const target of [select('a','c'),select('b','c')]) await assert.rejects(e.apply([flow('la _',target)],0),/consecutive/);
  await assert.rejects(e.apply([flow('a b c d e')],0),/“e”/);
  for(const input of ['_ la','a--b','-a','a-','a\\','a\\q','   ']) await assert.rejects(e.apply([flow(input)],0),/Verse|verse/);
  assert.deepEqual(e.snapshot(),d);
  const written=(await e.apply([flow(String.raw`Jean\-Luc a\ b \_`,select('e','a','c'))],0)).document;
  assert.deepEqual(values(written).map(row=>[row[0],row[2]]),[['a','Jean-Luc'],['c','a b'],['e','_']]);
});

test('replacement protects complete words and extension intervals, keeps formatting and references, and rejects complex content atomically',async()=>{
  const source=score(note('a','<lyric id="l" number="1"><syllabic>begin</syllabic><text font-style="italic">a</text></lyric>')+note('b','<lyric number="1"><syllabic>end</syllabic><text>b</text><extend type="start"/></lyric>')+note('c',lyric('','stop'))+note('d',lyric('keep'))+note('e','<lyric><text>x</text><elision> </elision><text>y</text></lyric>'));
  const e=await createScoreEditor(source);
  for(const selection of [select('a'),select('c'),select('a','c')]) await assert.rejects(e.apply([{...flow('new',selection),conflicts:'replace'}],0),/complete lyric/);
  await assert.rejects(e.apply([flow('new word here')],0),/confirm replacing/);
  await assert.rejects(e.apply([{...flow('new',select('e')),conflicts:'replace'}],0),/individual annotation/);
  const changed=(await e.apply([{...flow('new word here'),conflicts:'replace'}],0)).document;
  const xml=parseMusicXml(changed.xml);
  assert.equal(child(xml.getElementById('l')!,'text')!.getAttribute('font-style'),'italic'); assert.equal(child(xml.getElementById('l')!,'text')!.textContent,'new');
  assert.deepEqual(values(changed).map(v=>v[2]),['new','word','here','keep','x']);
  const referenced=score(note('a',lyric('before','start'))+note('b',lyric('','stop').replace('<extend','<extend color="#111111"'))+note('c'));
  const protectedEditor=await createScoreEditor(referenced);
  await assert.rejects(protectedEditor.apply([{...flow('a b'),conflicts:'replace'}],0),/individual annotation/);
  assert.equal(protectedEditor.snapshot().xml,referenced.xml);
});

test('a sparse word remains equal on replay and cannot enclose an unselected word in the same verse',async()=>{
  const base=score(note('a')+note('b')+note('c')), editor=await createScoreEditor(base), edit=flow('be-fore',select('a','c'));
  const first=(await editor.apply([edit],0)).document;
  assert.deepEqual((await editor.apply([edit],1)).document,first);
  const occupied=await createScoreEditor(score(note('a')+note('b',lyric('old'))+note('c')));
  await assert.rejects(occupied.apply([{...edit,conflicts:'replace'}],0),/complete lyric/);
});
test('extensions across triplets and a pickup use exact written positions and skip grace and cue notes',async()=>{
  const grace='<note id="grace"><grace/><pitch><step>D</step><octave>4</octave></pitch><voice>S</voice><type>eighth</type></note>';
  const triplet=(id:string)=>note(id).replace('<type>quarter</type>','<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>');
  const d=importScoreDocument(score(grace+triplet('a'),triplet('b')+triplet('c')+triplet('d')).xml.replace('<divisions>1</divisions>','<divisions>3</divisions>'));
  const editor=await createScoreEditor(d), result=await editor.apply([flow('la _ _ fin')],0);
  assert.deepEqual(values(result.document).map(l=>[l[0],l[2],l[4]]),[['a','la','start'],['b',undefined,'continue'],['c',undefined,'stop'],['d','fin',null]]);
  assert.deepEqual(inspectScoreDocument(result.document).notes.filter(n=>!n.grace).map(n=>n.at),['0','1/3','2/3','1']);
});
test('a project requires a native source and edits every occurrence of only that source',async()=>{
  const leaf=score(note('a')+note('b')), project=appendScoreSource(leaf,leaf);
  project.occurrences.push({...project.occurrences[0]!,id:'repeat'});
  const editor=await createScoreOwnerEditor(project), edit=flow('one _');
  assert.deepEqual(parseScoreEdits([edit]),[edit]);
  await assert.rejects(editor.apply([edit],0),/source score/);
  await editor.apply([edit],0,{sourceId:project.sources[0]!.id});
  assert.equal(values(editor.documentView()).length,4); assert.equal(values(editor.documentView(project.sources[1]!.id)).length,0);
  assert.equal(values(leaf).length,0);
});

test('SMF lyrics meta-events, original playback, source bindings and clip expression survive notation-only flow',async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:96},tracks:[[
    {type:'lyrics',meta:true,deltaTime:0,text:'recorded'},{type:'noteOn',channel:0,deltaTime:3,noteNumber:60,velocity:70},{type:'noteOff',channel:0,deltaTime:88,noteNumber:60,velocity:31},{type:'endOfTrack',meta:true,deltaTime:12}]]}));
  const midi=(await importMidiScore(bytes,{title:'Voice'})).document, clip=(await importClipScore([{pitch:60,startTime:.031,duration:.919,velocity:81,probability:.8}],{title:'Clip',sourceEndBeat:4})).document;
  for(const initial of [midi,clip]) {
    const id=inspectScoreDocument(initial).notes.find(n=>n.kind==='pitched')!.id, editor=await createScoreEditor(initial);
    const next=(await editor.apply([flow('字',select(id))],0)).document;
    assert.deepEqual(await exportScoreMidi(next),await exportScoreMidi(initial));
    const {xml:beforeXml,revision:beforeRevision,...before}=scorePerformanceView(initial),{xml:afterXml,revision:afterRevision,...after}=scorePerformanceView(next);
    assert.deepEqual(after,before); assert.notEqual(afterXml,beforeXml); assert.ok(afterRevision>beforeRevision);
  }
});

test('simultaneous verse extensions on two staves pair independently while a unique historical staff change survives',()=>{
  const d=score(note('a',lyric('top','start'))+note('b',lyric('','stop'))+back(2)+note('x',lyric('bottom','start'),'',2)+note('y',lyric('','stop'),'',2));
  const pairs=(d:ScoreDocument)=>lyricExtensions(indexMusicXml(parseMusicXml(d.xml))).spans.map(s=>s.map(e=>e.note.view.id));
  assert.deepEqual(pairs(d),[['a','b'],['x','y']]);
  assert.deepEqual(pairs(score(note('a',lyric('top','start'))+note('b',lyric('','stop'),'',2))),[['a','b']]);
  assert.deepEqual(pairs(score(note('a',lyric('top','start'))+note('b',lyric('','continue'),'',2)+note('c',lyric('','stop')))),[['a','b','c']]);
  assert.deepEqual(pairs(score(note('a',lyric('x','start'))+note('b',lyric('','stop'),'',2)+note('c',lyric('y','start'),'',2)+note('d',lyric('','stop')))),[['a','b'],['c','d']]);
});
