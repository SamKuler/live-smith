import { recordedDrumTies, meterCutDrumTies } from './support/recorded-drum-ties.js';
import { createVoiceExchangePreview } from '../../src/score/voice-exchange.js';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { parseMidi, writeMidi } from 'midi-file';
import { indexMusicXml } from '../../src/score/index.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';

const note = (id:string, beats:number, voice='1', staff=1, extra='', pitch='C') => `<note id="${id}"><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${beats*12}</duration><voice>${voice}</voice><staff>${staff}</staff>${extra}</note>`;
const rest = (id:string,beats:number,voice='1',staff=1) => `<note id="${id}"><rest/><duration>${beats*12}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`;
const back = (beats:number) => `<backup><duration>${beats*12}</duration></backup>`;
const make = (body:string) => importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:opaque"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${body}</measure></part></score-partwise>`);
const swap = (from='0', to='4', staves=[1], voices=['1','2']) => ({type:'swap-voices',range:{start:{partId:'P',measureIndex:0,offset:from},end:{partId:'P',measureIndex:0,offset:to},staves:staves.map(staff=>({partId:'P',staff}))},voices});
const views = (doc:ScoreDocument) => inspectScoreDocument(doc).notes;

test('public swap exchanges the complete unequal rhythms on one staff in one history step, retaining XML objects and the other staff', async()=>{
  const score = make(note('a',1,'1',1,'<stem>up</stem><lyric id="word"><text>La</text></lyric><x:payload><!--keep--><?layout keep?></x:payload>')+rest('ar',1)+note('b',2)+back(4)+note('c',2,'2',1,'<stem>down</stem>','G')+note('d',2,'2',1,'','A')+back(4)+note('low',4,'1',2,'','F'));
  const editor=await createScoreEditor(score), result=await editor.apply(parseScoreEdits([swap()]),0);
  assert.deepEqual(views(result.document).map(n=>[n.id,n.voice,n.at,n.duration]),[['a','2','0','1'],['ar','2','1','1'],['b','2','2','2'],['c','1','0','2'],['d','1','2','2'],['low','1','0','4']]);
  const original=parseMusicXml(score.xml), xml=parseMusicXml(result.document.xml);
  for(const id of ['a','ar','b','c','d']) { const old=original.getElementById(id)!, current=xml.getElementById(id)!; child(current,'voice')!.textContent=childText(old,'voice')!;assert.equal(current.toString(),old.toString()); }
  assert.deepEqual(await editor.undo(1),{...score,revision:2});assert.equal((await editor.redo(2)).xml,result.document.xml);
});

test('exact half-open ranges split plain rests and voiced forwards while keeping cursor-only movements and adjacent onsets', async()=>{
  const score=make(rest('r',4)+back(4)+'<forward id="f"><duration>48</duration><voice>2</voice><staff>1</staff></forward>'+back(4)+'<forward><duration>24</duration></forward>'+note('outside',2,'other'));
  const editor=await createScoreEditor(score), result=await editor.apply(parseScoreEdits([swap('1','3')]),0);
  assert.deepEqual(views(result.document).filter(n=>n.kind==='rest').map(n=>[n.at,n.duration,n.voice]),[['0','1','1'],['1','1','2'],['2','1','2'],['3','1','1']]);
  const xml=parseMusicXml(result.document.xml), forwards=Array.from(xml.getElementsByTagName('forward'));
  assert.deepEqual(forwards.map(f=>[childText(f,'duration'),childText(f,'voice')]),[['12','2'],['24','1'],['12','2'],['24',undefined]]);
  assert.equal(views(result.document).find(n=>n.id==='outside')!.at,'2');
});

test('one empty side accepts native voice names and two empty sides preserve revision and history',async()=>{
  const score=make(note('a',1,'alto')+note('b',1,'alto')+'<forward><duration>24</duration></forward>');
  const editor=await createScoreEditor(score);
  const empty=await editor.apply(parseScoreEdits([swap('2','4',[1],['alto','tenor'])]),0);
  assert.deepEqual(empty.document,score);assert.equal(editor.canUndo,false);
  const result=await editor.apply(parseScoreEdits([swap('0','1',[1],['alto','tenor'])]),0);
  assert.deepEqual(views(result.document).map(n=>[n.id,n.voice]),[['a','tenor'],['b','alto']]);
});

test('partial cross-staff beam rejects atomically and explicitly selecting both staves retains the authored group',async()=>{
  const score=make(note('a',0.5,'1',1,'<type>eighth</type><beam number="1" color="#445566">begin</beam>')+note('b',0.5,'1',2,'<type>eighth</type><beam number="1">continue</beam>')+note('c',0.5,'1',1,'<type>eighth</type><beam number="1">end</beam>'));
  const editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('0','3/2')]),0),/beam.*staff|staff.*beam/i);
  assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
  const result=await editor.apply(parseScoreEdits([swap('0','3/2',[1,2])]),0);
  assert.deepEqual(views(result.document).map(n=>n.voice),['2','2','2']);
  assert.deepEqual(Array.from(parseMusicXml(result.document.xml).getElementsByTagName('beam')).map(b=>b.textContent),['begin','continue','end']);
});

const midi = async(doc:Parameters<typeof exportScoreMidi>[0])=>parseMidi(await exportScoreMidi(doc));
const backing=(doc:ScoreDocument)=>{const {xml:_xml,revision:_revision,...rest}=structuredClone(doc);return rest;};

test('grace, chords, explicit stems and opaque leaf payloads travel with the same native heads and exact SMF events',async()=>{
  const score=make('<direction id="dir"><direction-type><words>Solo</words></direction-type><voice><![CDATA[alto]]><!--voice--><x:data>foreign</x:data></voice><staff>1</staff></direction>'+
    '<note id="g"><grace steal-time-following="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>alto</voice><type>eighth</type><staff>1</staff></note>'+
    note('a',1,'alto',1,'<stem>up</stem><x:data ref="a"/>')+note('ch',1,'alto',1,'','E').replace('<pitch>','<chord/><pitch>')+
    '<forward id="f"><duration>12</duration><voice>alto</voice><staff>1</staff></forward>'+back(2)+note('b',2,'tenor',1,'<stem>down</stem>','G'));
  const editor=await createScoreEditor(score), before=await midi(score), result=await editor.apply(parseScoreEdits([swap('0','2',[1],['alto','tenor'])]),0);
  assert.deepEqual(views(result.document).map(n=>[n.id,n.voice]),[['g','tenor'],['a','tenor'],['ch','tenor'],['b','alto']]);assert.deepEqual(await midi(result.document),before);
  const xml=parseMusicXml(result.document.xml), direction=xml.getElementById('dir')!, voice=child(direction,'voice')!;
  assert.equal(childText(direction,'voice'),'tenor');assert.equal(childText(xml.getElementById('f')!,'voice'),'tenor');
  assert.equal(voice.firstChild!.nodeType,4);assert.equal(voice.firstChild!.nodeValue,'tenor');
  assert.equal(voice.childNodes[1]!.nodeType,8);assert.equal(voice.childNodes[1]!.nodeValue,'voice');
  assert.equal(voice.getElementsByTagNameNS('urn:opaque','data')[0]!.textContent,'foreign');
  assert.equal(childText(xml.getElementById('a')!,'stem'),'up');assert.equal(childText(xml.getElementById('b')!,'stem'),'down');
  const round=await editor.apply(parseScoreEdits([swap('0','2',[1],['alto','tenor'])]),1);
  assert.deepEqual(views(round.document),views(score));
  assert.equal(parseMusicXml(round.document.xml).toString(),parseMusicXml(score.xml).toString());
});

test('a grace borrowing from outside the range rejects with no donor reassignment',async()=>{
  const score=make(note('a',1)+ '<note id="g"><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type><staff>1</staff></note>'+note('b',1)+back(2)+note('other',1,'2')+note('next',1,'2'));
  const editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('1','2')]),0),/grace timing/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
  const changed=await editor.apply(parseScoreEdits([swap('0','2')]),0);assert.deepEqual(await midi(changed.document),await midi(score));
});

test('cross-bar ties and same-pitch peers retain separate complete relations; partial ranges preserve redo on failure',async()=>{
  const tied=(id:string,type:string,voice='1')=>note(id,1,voice,1,`<notations><tied type="${type}"/></notations>`).replace('<voice>',`<tie type="${type}"/><voice>`);
  const score=make('<forward><duration>36</duration></forward>'+tied('head','start')+back(1)+note('peer1',1,'2')+'</measure><measure number="2">'+tied('tail','stop')+back(1)+note('peer2',1,'2'));
  const full={...swap('3','1'),range:{...swap().range,start:{partId:'P',measureIndex:0,offset:'3'},end:{partId:'P',measureIndex:1,offset:'1'}}};
  const editor=await createScoreEditor(score), changed=await editor.apply(parseScoreEdits([full]),0);assert.deepEqual(await midi(changed.document),await midi(score));
  await editor.undo(1);assert.equal(editor.canRedo,true);
  await assert.rejects(editor.apply(parseScoreEdits([swap('3','4')]),2),/complete tie/);assert.equal(editor.documentView().revision,2);assert.equal(editor.canRedo,true);assert.equal(editor.canUndo,false);
  assert.equal((await editor.redo(2)).xml,changed.document.xml);
});

test('complete nested tuplets retain their original bracket identities and membership while partial inner or outer groups reject',async()=>{
  const editor=await createScoreEditor(createScoreDocument({title:'Nested',parts:[{id:'P',name:'Piano',presetId: 'piano'}],measures:1,meter:{beats:4,beatType:4}}));
  const position={partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
  await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:{value:'eighth',dots:0}}],0);
  await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1);
  await editor.apply([{type:'insert-event',position,duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],2);
  const before=editor.snapshot(), groups=(s:ScoreDocument)=>[...markedTuplets(indexMusicXml(parseMusicXml(s.xml)).notes.values()).values()].map(g=>[g.view.id,g.view.noteIds,g.view.parentId,g.view.actual,g.view.normal]);
  await assert.rejects(editor.apply(parseScoreEdits([swap('0','1/5')]),3),/complete|tuplet/);assert.deepEqual(editor.snapshot(),before);
  const result=await editor.apply(parseScoreEdits([swap('0','4')]),3);assert.deepEqual(groups(result.document),groups(before));assert.deepEqual(await midi(result.document),await midi(before));
});

test('lyric extension membership is closed while a part-scoped slur may keep its pairing across the range',async()=>{
  const lyrics=make(note('a',1,'1',1,'<lyric number="1"><text>Ah</text><extend type="start"/></lyric>')+note('b',1)+note('c',1,'1',1,'<lyric number="1"><extend type="stop"/></lyric>'));
  const editor=await createScoreEditor(lyrics);await assert.rejects(editor.apply(parseScoreEdits([swap('0','1')]),0),/extend/);assert.deepEqual(editor.snapshot(),lyrics);
  const result=await editor.apply(parseScoreEdits([swap('0','3')]),0);assert.deepEqual(views(result.document).map(n=>n.voice),['2','2','2']);
  const slur=make(note('a',1,'1',1,'<notations><slur number="1" type="start"/></notations>')+note('b',1,'1',1,'<notations><slur number="1" type="stop"/></notations>'));
  const other=await createScoreEditor(slur), changed=await other.apply(parseScoreEdits([swap('0','1')]),0);
  assert.deepEqual(views(changed.document).map(n=>n.voice),['2','1']);assert.deepEqual(Array.from(parseMusicXml(changed.document.xml).getElementsByTagName('slur')).map(s=>s.getAttribute('type')),['start','stop']);
});

test('voice dynamics retain their effective context outside the range, including a shared reset and complete SMF controls',async()=>{
  const direction=(id:string,value:number,voice?:string)=>`<direction id="${id}"><direction-type><dynamics><mf/></dynamics></direction-type>${voice?`<voice>${voice}</voice>`:''}<staff>1</staff><sound dynamics="${value}"/></direction>`;
  const score=make(direction('dynamic',55,'1')+note('a',1)+note('b',1)+direction('reset',85)+note('c',1)+note('d',1)+back(4)+note('e0',1,'2',1,'','G')+note('e',1,'2',1,'','G')+note('f',2,'2',1,'','A'));
  const editor=await createScoreEditor(score);await assert.rejects(editor.apply(parseScoreEdits([swap('1','2')]),0),/voice direction/);assert.deepEqual(editor.snapshot(),score);
  const result=await editor.apply(parseScoreEdits([swap('0','2')]),0);assert.deepEqual(await midi(result.document),await midi(score));
  assert.equal(childText(parseMusicXml(result.document.xml).getElementById('dynamic')!,'voice'),'2');assert.deepEqual(views(result.document).filter(n=>['c','d','f'].includes(n.id)).map(n=>n.voice),['1','1','2']);
});

test('unscoped directions and decorated boundary rests require explicit complete ownership',async()=>{
  const score=make('<direction><direction-type><words>Solo</words></direction-type><voice>1</voice></direction>'+note('a',1)+back(1)+note('b',1,'1',2));
  const editor=await createScoreEditor(score);await assert.rejects(editor.apply(parseScoreEdits([swap('0','1')]),0),/voice direction.*staff 1, 2/);
  assert.equal((await editor.apply(parseScoreEdits([swap('0','1',[1,2])]),0)).document.revision,1);
  for(const body of [rest('r',4).replace('<rest/>','<rest><display-step>C</display-step><display-octave>4</display-octave></rest>'),rest('r',4)+'<x:reference ref="r"/>']) {
    const initial=make(body), other=await createScoreEditor(initial);await assert.rejects(other.apply(parseScoreEdits([swap('1','3')]),0),/rest with attached/);assert.deepEqual(other.snapshot(),initial);
  }
});

test('a full unique project placement resolves source coordinates; repeated and cropped placements require explicit source editing',async()=>{
  const leaf=make(note('a',2)+back(2)+note('b',2,'2'));
  const initial=projectFromLeaf(leaf), sourceId=initial.sources[0]!.id;
  for(const kind of ['unique','repeat','crop'] as const) {
    const project=JSON.parse(JSON.stringify(initial)) as typeof initial;
    if(kind==='repeat')project.occurrences.push({...project.occurrences[0]!,id:'again',at:'4'});
    if(kind==='crop')Object.assign(project.occurrences[0]!,{sourceStart:'1',sourceEnd:'2'});
    const editor=await createScoreOwnerEditor(project), displayed=inspectScoreDocument(editor.documentView()), partId=displayed.parts[0]!.id;
    const edit=swap('0',kind==='crop'?'1':'2');edit.range={start:{partId,measureIndex:0,offset:'0'},end:{partId,measureIndex:0,offset:kind==='crop'?'1':'2'},staves:[{partId,staff:1}]};
    if(kind==='unique') {
      const result=await editor.apply(parseScoreEdits([edit]),0);assert.equal(result.document.version,3);if(result.document.version!==3)throw Error();assert.deepEqual(views(result.document.sources[0]!.document).map(n=>n.voice),['2','1']);
    } else {
      await assert.rejects(editor.apply(parseScoreEdits([edit]),0),/source.*cropped|source.*repeated/);assert.deepEqual(editor.snapshot(),project);
      await editor.apply(parseScoreEdits([swap('0','2')]),0,{sourceId});
      assert.deepEqual(inspectScoreDocument(editor.documentView()).notes.map(n=>n.voice),kind==='repeat'?['2','1','2','1']:['2','1']);
    }
  }
});

for(const kind of ['midi','clip'] as const)test(`${kind} backing, exact endpoint residuals, full SMF events and portable XML/MXL survive swap and one Undo`,async()=>{
  const document=kind==='clip'?(await importClipScore([{pitch:60,startTime:0.12,duration:1.61,velocity:89,releaseVelocity:31,probability:0.75,velocityDeviation:4,muted:false,selected:true},{pitch:67,startTime:0.23,duration:0.51,velocity:79,releaseVelocity:27}],{title:'Clip',grid:'1/16',sourceEndBeat:4})).document:
    (await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[{type:'portPrefix',meta:true,port:7,deltaTime:0},{type:'programChange',deltaTime:0,channel:2,programNumber:42},{type:'controller',deltaTime:0,channel:2,controllerType:11,value:97},{type:'sysEx',deltaTime:0,data:[1,2,0xf7]},{type:'noteOn',deltaTime:23,channel:2,noteNumber:60,velocity:89},{type:'noteOn',deltaTime:29,channel:2,noteNumber:67,velocity:79},{type:'noteOff',deltaTime:213,channel:2,noteNumber:67,velocity:27},{type:'noteOff',deltaTime:524,channel:2,noteNumber:60,velocity:31},{type:'endOfTrack',deltaTime:171}]]})),{title:'MIDI',grid:'1/16'})).document;
  const index=inspectScoreDocument(document),part=index.parts[0]!,labels=[...new Set(index.notes.filter(n=>n.kind==='pitched').map(n=>n.voice))];assert.equal(labels.length,2);
  const last=part.measures.at(-1)!, edit=swap('0',last.duration,[1],labels);edit.range={start:{partId:part.id,measureIndex:0,offset:'0'},end:{partId:part.id,measureIndex:part.measures.length-1,offset:last.duration},staves:[{partId:part.id,staff:1}]};
  const editor=await createScoreEditor(document), result=await editor.apply(parseScoreEdits([edit]),0);
  assert.deepEqual(backing(result.document),backing(document));assert.deepEqual(await midi(result.document),await midi(document));
  if(kind==='clip'){const perf=structuredClone(document),group=perf.groups.find(g=>g.kind==='clip')!;assert.deepEqual(await projectLinkedClip(result.document,group.id,part.id),await projectLinkedClip(document,group.id,part.id));}
  for(const compressed of [false,true]) {const bytes=Buffer.from(exportScoreOwnerXml(result.document)),reopened=importPortableScore(importScoreFile(compressed?compressMusicXml(bytes):bytes,compressed?'swap.mxl':'swap.musicxml'));assert.deepEqual(await midi(reopened),await midi(result.document));assert.deepEqual(backing(reopened as ScoreDocument),backing(result.document));}
  assert.deepEqual(await editor.undo(1),{...document,revision:2});assert.equal((await editor.redo(2)).xml,result.document.xml);
});

test('a middle lyric extender and an unmarked tuplet preserve their complete voice membership',async()=>{
  const tuplet=(id:string)=>note(id,1/3,'1',1,'<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>');
  for(const [body,from,to] of [[tuplet('a')+tuplet('b')+tuplet('c'),'1/3','2/3'],[note('a',1,'1',1,'<lyric><text>Ah</text><extend type="start"/></lyric>')+note('b',1)+note('c',1,'1',1,'<lyric><extend type="stop"/></lyric>'),'1','2'],[note('a',1,'1',1,'<lyric><syllabic>begin</syllabic><text>ma</text></lyric>')+note('b',1,'1',1,'<lyric><syllabic>end</syllabic><text>ry</text></lyric>'),'1','2']]) {
    const score=make(body!),editor=await createScoreEditor(score);await assert.rejects(editor.apply(parseScoreEdits([swap(from,to)]),0),/tuplet|extend|lyric word/);assert.deepEqual(editor.snapshot(),score);
  }
});

test('schema and candidate reject invalid ranges, voices and staff ownership without mutating a valid score',async()=>{
  const initial=make(note('a',4)),editor=await createScoreEditor(initial);
  for(const edit of [swap('1','1'),swap('2','1'),swap('0','4',[3]),swap('0','4',[1,1]),swap('0','4',[1],['1','1']),swap('0','4',[1],['','2']),swap('0','4',[1],[' 1','2'])]) {
    await assert.rejects(async()=>editor.apply(parseScoreEdits([edit]),0));assert.deepEqual(editor.snapshot(),initial);assert.equal(editor.canUndo,false);
  }
});

test('named layout and pitch view address one visible part without changing hidden parts, transposition, TAB fingering or other sources',async()=>{
  let leaf=make(note('a',2,'1',1,'<notations><technical><string>2</string><fret>3</fret></technical></notations>')+back(2)+note('b',2,'2',1,'','G'));
  leaf=importScoreDocument(leaf.xml.replace('<staves>2</staves>','<staves>2</staves><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>').replace('</part-list>','<score-part id="Hidden"><part-name>Hidden</part-name></score-part></part-list>').replace('</score-partwise>','<part id="Hidden"><measure><attributes><divisions>12</divisions></attributes>'+note('hidden',2)+'</measure></part></score-partwise>'));
  const project=appendScoreSource(projectFromLeaf(leaf),make(note('foreign',2)),{placement:{at:0,shift:0}}), initial=await createScoreOwnerEditor(project), parts=inspectScoreDocument(initial.documentView()).parts;
  project.layouts=[{id:'visible',name:'Visible',partIds:[parts[0]!.id]}];
  for(const pitchView of ['concert','written'] as const) {
    const editor=await createScoreOwnerEditor(project),visible=inspectScoreDocument(editor.documentView(undefined,pitchView,'visible')),partId=visible.parts[0]!.id;
    const edit=swap('0','2');edit.range={start:{partId,measureIndex:0,offset:'0'},end:{partId,measureIndex:0,offset:'2'},staves:[{partId,staff:1}]};
    const result=await editor.apply(parseScoreEdits([edit]),0,{pitchView});assert.equal(result.document.version,3);if(result.document.version!==3)throw Error();
    const original=parseMusicXml(project.sources[0]!.document.xml),changed=parseMusicXml(result.document.sources[0]!.document.xml);
    assert.equal(changed.getElementById('hidden')!.toString(),original.getElementById('hidden')!.toString());assert.equal(child(changed.getElementById('a')!,'notations')!.toString(),child(original.getElementById('a')!,'notations')!.toString());
    assert.deepEqual(views(result.document.sources[0]!.document).map(n=>n.midiPitch),views(project.sources[0]!.document).map(n=>n.midiPitch));
    assert.deepEqual(result.document.sources[1],project.sources[1]);assert.deepEqual(result.document.occurrences,project.occurrences);assert.deepEqual(result.document.layouts,project.layouts);
  }
});

test('a voice-specific numeric Fine beyond the half-open range keeps the identity of its final sounding event',async()=>{
  const score=make(note('a',1)+back(1)+note('b',1,'2',1,'','G')+'<direction id="fine"><direction-type><words>Fine</words></direction-type><voice>1</voice><staff>1</staff><sound fine="6"/></direction>');
  const editor=await createScoreEditor(score),before=await midi(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('0','1')]),0),/Fine timing.*Beat 2/);
  assert.deepEqual(editor.snapshot(),score);assert.deepEqual(await midi(editor.snapshot()),before);
});

test('plain partial forward accepts exact fractional boundaries and generated rest IDs respect foreign XML identities',async()=>{
  const initial=make('<forward id="f"><duration>12</duration><voice>1</voice><staff>1</staff></forward>'+back(1)+rest('r',1)+'<x:data xml:id="ls-voice-segment-1"/>');
  const editor=await createScoreEditor(initial);
  const result=await editor.apply(parseScoreEdits([swap('1/4','3/4')]),0),xml=parseMusicXml(result.document.xml);
  assert.deepEqual(Array.from(xml.getElementsByTagName('forward')).map(f=>[childText(f,'duration'),childText(f,'voice')]),[['3','1'],['6','2'],['3','1']]);
  assert.equal(xml.getElementsByTagNameNS('urn:opaque','data')[0]!.getAttribute('xml:id'),'ls-voice-segment-1');assert.equal(views(result.document).some(n=>n.id==='ls-voice-segment-1'),false);
  assert.equal(childText(xml.getElementsByTagName('attributes')[0]!,'divisions'),'12');
});

test('a staffless direction with one actual voice anchor can exchange that staff while unrelated lower-staff material stays intact',async()=>{
  const initial=make('<direction id="mark"><direction-type><words>Solo</words></direction-type><voice>alto</voice></direction>'+note('a',1,'alto')+back(1)+note('low',1,'bass',2));
  const editor=await createScoreEditor(initial),result=await editor.apply(parseScoreEdits([swap('0','1',[1],['alto','tenor'])]),0);
  assert.equal(childText(parseMusicXml(result.document.xml).getElementById('mark')!,'voice'),'tenor');assert.deepEqual(views(result.document).map(n=>n.voice),['tenor','bass']);
});

test('foreign direction payloads retain opaque ownership without acquiring MusicXML wedge semantics',async()=>{
  const initial=make('<direction id="mark"><direction-type><words>Solo</words><x:wedge type="start"><x:data/></x:wedge></direction-type><voice>1</voice><staff>1</staff></direction>'+note('a',1)+note('b',1));
  const editor=await createScoreEditor(initial),result=await editor.apply(parseScoreEdits([swap('0','1')]),0);
  assert.deepEqual(views(result.document).map(n=>n.voice),['2','1']);
  assert.equal(parseMusicXml(result.document.xml).getElementsByTagNameNS('urn:opaque','wedge')[0]!.toString(),parseMusicXml(initial.xml).getElementsByTagNameNS('urn:opaque','wedge')[0]!.toString());
});

for(const fixture of ['grace-repeat-pedal','repeat-pedal','piano-valid-ties'])test(`complete ${fixture} keeps every SMF event across repeated playback and voice exchange`,async()=>{
  const initial=importScoreDocument(readFileSync(new URL('./support/midi-export/'+fixture+'.musicxml',import.meta.url),'utf8'));
  const index=indexMusicXml(parseMusicXml(initial.xml)),part=index.view.parts[0]!,last=part.measures.at(-1)!;
  const staves=index.view.parts.flatMap(p=>Array.from({length:Math.max(...index.measures.filter(m=>m.partId===p.id).flatMap(m=>m.contexts.map(c=>c.staffCount)))},(_,i)=>({partId:p.id,staff:i+1})));
  const editor=await createScoreEditor(initial),changed=await editor.apply([{type:'swap-voices',voices:['1','2'],range:{start:{partId:part.id,measureIndex:0,offset:'0'},end:{partId:part.id,measureIndex:part.measures.length-1,offset:last.duration},staves}}],0);
  assert.deepEqual(await midi(changed.document),await midi(initial));
});

const rawNote=(id:string,duration=1,voice='1',staff=1,pitch='C',extra='')=>`<note id="${id}"><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${voice}</voice><staff>${staff}</staff>${extra}</note>`;
const rawScore=(body:string)=>importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>'+body+'</measure></part></score-partwise>');
const rawGrace=(timing='previous')=>`<note id="grace"><grace steal-time-${timing}="25"/><pitch><step>B</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type><staff>1</staff></note>`;
const rawRest='<note id="rest"><rest/><duration>4</duration><voice>1</voice><staff>1</staff></note>';
const rawBackup='<backup><duration>4</duration></backup>';
const rawDirection=(id:string,mark:string,staff='1')=>`<direction id="${id}"><direction-type>${mark}</direction-type><voice>1</voice>${staff?`<staff>${staff}</staff>`:''}</direction>`;
const rawSpans=(doc:ScoreDocument)=>indexMusicXml(parseMusicXml(doc.xml)).annotations.annotations.filter(a=>'startEndpointId' in a.view).map(a=>{const v=a.view;if(!('startEndpointId'in v))throw Error();return [v.kind,v.startEndpointId,v.endEndpointId,v.continueEndpointIds];});

test('grace borrowing across alternate endings preserves the actual common-bar donor on each playback visit',async()=>{
  const body='<barline location="left"><repeat direction="forward"/></barline>'+rawNote('common',4,'1',1,'C')+rawBackup+rawNote('common2',4,'2',1,'F')+
    '</measure><measure number="2"><barline location="left"><ending number="1" type="start"/></barline>'+rawNote('first',4,'1',1,'D')+rawBackup+rawNote('first2',4,'2',1,'G')+
    '<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure><measure number="3"><barline location="left"><ending number="2" type="start"/></barline>'+rawGrace()+rawNote('second',4,'1',1,'E')+'<barline location="right"><ending number="2" type="stop"/></barline>';
  const score=rawScore(body),editor=await createScoreEditor(score),before=await midi(score);
  const command={...swap(),range:{...swap().range,start:{partId:'P',measureIndex:1,offset:'0'},end:{partId:'P',measureIndex:2,offset:'4'}}};
  await assert.rejects(editor.apply(parseScoreEdits([command]),0),/grace/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);assert.deepEqual(await midi(editor.snapshot()),before);
  command.range.start.measureIndex=0;const complete=await editor.apply(parseScoreEdits([command]),0);assert.deepEqual(await midi(complete.document),before);
});

for(const kind of ['grace','Fine'] as const)test(`a partial rest preserves actual ${kind} timing, and exchanging the complete rest retains all SMF events`,async()=>{
  const score=rawScore(kind==='grace'?rawGrace('following')+rawRest:rawRest+rawBackup+rawNote('sounding',4,'fixed',1,'F')+'<direction><direction-type><words>Fine</words></direction-type><sound fine="8"/></direction>');
  const editor=await createScoreEditor(score),before=await midi(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('1','2')]),0),kind==='grace'?/grace/:/Fine/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
  const complete=await editor.apply(parseScoreEdits([swap('0','4')]),0);assert.deepEqual(await midi(complete.document),before);
});

for(const kind of ['pedal','octave-shift'] as const)test(`${kind} retains canonical start and stop ownership across a voice exchange`,async()=>{
  const start=kind==='pedal'?'<pedal id="start" type="start" line="yes"/>':'<octave-shift id="start" type="up" size="8"/>';
  const stop=kind==='pedal'?'<pedal id="stop" type="stop" line="yes"/>':'<octave-shift id="stop" type="stop" size="8"/>';
  const score=rawScore(rawDirection('ds',start)+rawNote('a')+rawDirection('de',stop)+'<forward><duration>1</duration></forward>'),editor=await createScoreEditor(score);
  const before=rawSpans(score);assert.equal(before.length,1);
  await assert.rejects(editor.apply(parseScoreEdits([swap('0','1')]),0));assert.deepEqual(editor.snapshot(),score);
  const complete=await editor.apply(parseScoreEdits([swap('0','2')]),0);assert.deepEqual(rawSpans(complete.document),before);assert.deepEqual(await midi(complete.document),await midi(score));
});

test('each syllable of an elided lyric retains its incoming and outgoing word connection',async()=>{
  const score=rawScore(rawNote('a',1,'1',1,'C','<lyric><syllabic>begin</syllabic><text>Al</text></lyric>')+rawNote('b',1,'1',1,'D','<lyric><syllabic>end</syllabic><text>le</text><elision>‿</elision><syllabic>begin</syllabic><text>lu</text></lyric>')+rawNote('c',1,'1',1,'E','<lyric><syllabic>end</syllabic><text>ia</text></lyric>'));
  const editor=await createScoreEditor(score);await assert.rejects(editor.apply(parseScoreEdits([swap('0','2')]),0),/lyric/);assert.deepEqual(editor.snapshot(),score);
  const result=await editor.apply(parseScoreEdits([swap('0','3')]),0);assert.deepEqual(views(result.document).map(n=>n.voice),['2','2','2']);
});

for(const upper of [false,true])test(`a staffless direction anchored on an unselected staff preserves that owner when the selected staff is ${upper?'populated':'empty'}`,async()=>{
  const score=rawScore(rawDirection('solo','<words>Solo</words>','')+rawNote('lower',1,'1',2,'D')+(upper?rawNote('upper'):'')),editor=await createScoreEditor(score);
  const result=await editor.apply(parseScoreEdits([swap('0',upper?'2':'1')]),0);assert.equal(result.document.revision,upper?1:0);assert.equal(editor.canUndo,upper);
  assert.equal(childText(parseMusicXml(result.document.xml).getElementById('solo')!,'voice'),'1');assert.equal(views(result.document).find(n=>n.id==='lower')!.voice,'1');
  if(upper)assert.equal(views(result.document).find(n=>n.id==='upper')!.voice,'2');else assert.deepEqual(result.document,score);
});

test('two independent staff-local tremolo pairs keep their canonical endpoints while only the upper voice exchanges',async()=>{
  const trem=(id:string,kind:string,staff:number)=>rawNote(id,1,'1',staff,staff===1?'C':'D',`<notations><ornaments><tremolo type="${kind}">2</tremolo></ornaments></notations>`);
  const score=rawScore(trem('a','start',1)+trem('b','stop',1)+'<backup><duration>2</duration></backup>'+trem('c','start',2)+trem('d','stop',2)),editor=await createScoreEditor(score),before=rawSpans(score);assert.equal(before.length,2);
  const result=await editor.apply(parseScoreEdits([swap('0','2')]),0);assert.deepEqual(rawSpans(result.document),before);assert.deepEqual(views(result.document).map(n=>n.voice),['2','2','1','1']);
});

test('an unspellable partial rest reports its original part, staff and complete written interval',async()=>{
  const score=rawScore(rawNote('a')+'<note id="r"><rest/><duration>3</duration><voice>1</voice><staff>1</staff></note>'),editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('2','7/3')]),0),/Piano.*staff 1.*Beat 2.*Beat 5/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
});


test('fixed-ticket previews restore private XML after valid splits and failed performed-timing candidates',async()=>{
  for(const body of [rawRest,rawGrace('following')+rawRest]) {
    const score=rawScore(body),original=parseMusicXml(score.xml),index=indexMusicXml(original),preview=createVoiceExchangePreview(index);
    const whole=parseScoreEdits([swap('0','4')])[0]!;if(whole.type!=='swap-voices')throw Error();
    const partial=parseScoreEdits([swap('1','2')])[0]!;if(partial.type!=='swap-voices')throw Error();
    const reference=createVoiceExchangePreview(index).inspect(whole);
    for(let i=0;i<3;i++) {
      if(body.includes('<grace'))assert.throws(()=>preview.inspect(partial),/grace/);
      else assert.deepEqual(preview.inspect(partial),createVoiceExchangePreview(index).inspect(partial));
      assert.deepEqual(preview.inspect(whole),reference);
    }
    assert.equal(original.toString(),parseMusicXml(score.xml).toString());
    const editor=await createScoreEditor(score),result=await editor.apply([whole],0);assert.deepEqual(result.selection,reference.selection);
  }
});

test('an unrepresentable forward split identifies its original staff and full interval',async()=>{
  const score=rawScore('<forward><duration>1</duration><voice>1</voice><staff>1</staff></forward>'),editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('0','1/3')]),0),/Piano.*staff 1.*Beat 1.*Beat 2/);assert.deepEqual(editor.snapshot(),score);
});


test('a staffless numeric Fine retains its actual lower-staff final event when editing a later upper-staff note',async()=>{
  const score=rawScore(rawNote('lower',1,'1',2,'D')+'<direction id="fine"><direction-type><words>Fine</words></direction-type><voice>1</voice><sound fine="2"/></direction>'+rawNote('upper')),editor=await createScoreEditor(score),before=await midi(score);
  const result=await editor.apply(parseScoreEdits([swap('1','2')]),0);assert.deepEqual(views(result.document).map(n=>n.voice),['1','2']);assert.equal(childText(parseMusicXml(result.document.xml).getElementById('fine')!,'voice'),'1');assert.deepEqual(await midi(result.document),before);
});

test('splitting an ordinary rest on another staff leaves existing grace playback intact',async()=>{
  const body=rawRest+rawBackup+rawGrace('following').replace('<staff>1</staff>','<staff>2</staff>')+rawRest.replace('id="rest"','id="lower"').replace('<staff>1</staff>','<staff>2</staff>');
  const score=rawScore(body),editor=await createScoreEditor(score),before=await midi(score),result=await editor.apply(parseScoreEdits([swap('1','2')]),0);
  assert.equal(result.document.revision,1);assert.deepEqual(await midi(result.document),before);assert.equal(views(result.document).find(n=>n.id==='lower')!.duration,'4');
});


test('a decorated forward reports both boundaries while preserving the complete opaque node',async()=>{
  const score=rawScore('<forward id="f" color="#884422"><duration>4</duration><voice>1</voice><staff>1</staff></forward>'),editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('1','2')]),0),/Piano.*staff 1.*Beat 1.*Beat 5/);assert.deepEqual(editor.snapshot(),score);
});

for(const carrier of ['sound','direction'] as const)test(`${carrier} Fine reads the same final event before and after rest segmentation`,async()=>{
  const sound='<sound fine="8"/>',fine=carrier==='sound'?sound:'<direction><direction-type><words>Fine</words></direction-type>'+sound+'</direction>';
  const score=rawScore(rawRest+rawBackup+rawNote('fixed',4,'3',1,'F')+fine),editor=await createScoreEditor(score),before=await midi(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('1','2')]),0),/Fine/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
  const complete=await editor.apply(parseScoreEdits([swap()]),0);assert.deepEqual(await midi(complete.document),before);
});

test('a mixed words and dynamics carrier keeps its point anchor after a shared dynamics reset',async()=>{
  const mixed=rawDirection('solo','<words>Solo</words><dynamics><p/></dynamics>',''),reset='<direction><direction-type><dynamics><ff/></dynamics></direction-type></direction>';
  const score=rawScore(mixed+reset+rawNote('upper')+'<backup><duration>1</duration></backup>'+rawNote('lower',1,'3',2,'F')),editor=await createScoreEditor(score),before=await midi(score);
  const result=await editor.apply(parseScoreEdits([swap('0','1')]),0);
  assert.equal(childText(parseMusicXml(result.document.xml).getElementById('solo')!,'voice'),'2');assert.deepEqual(views(result.document).map(n=>n.voice),['2','3']);assert.deepEqual(await midi(result.document),before);
  const conflicting=rawScore(mixed+rawNote('upper')+rawNote('laterLower',1,'1',2,'F')),other=await createScoreEditor(conflicting);
  await assert.rejects(other.apply(parseScoreEdits([swap('0','1')]),0),/staff 1, 2/);assert.deepEqual(other.snapshot(),conflicting);
});

for(const populated of [false,true])test(`unknown staff ownership diagnoses a partial staff selection with ${populated?'an earlier note':'no notes'}`,async()=>{
  const score=rawScore((populated?rawNote('upper'):'')+rawDirection('solo','<words>Solo</words>','')+'<forward><duration>1</duration></forward>'),editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap('0',populated?'2':'1')]),0),/all staves.*Piano.*Beat/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
  const complete=await editor.apply(parseScoreEdits([swap('0',populated?'2':'1',[1,2])]),0);assert.equal(childText(parseMusicXml(complete.document.xml).getElementById('solo')!,'voice'),'2');
});

const independentGraceScore=()=>{
  const score=rawScore(rawNote('upper'));
  return importScoreDocument(score.xml.replace('</part-list>','<score-part id="Q"><part-name>Violin</part-name></score-part></part-list>').replace('</score-partwise>','<part id="Q"><measure><attributes><divisions>1</divisions></attributes>'+rawGrace('following')+'<forward><duration>1</duration></forward></measure></part></score-partwise>'));
};

test('an independent part retains its existing local grace limitation while the edited part keeps its complete SMF',async()=>{
  const score=independentGraceScore();score.layouts=[{id:'solo',name:'Piano',partIds:['P']}];
  const before=await exportScoreMidi(score,{layoutId:'solo'}),xml=parseMusicXml(score.xml),editor=await createScoreEditor(score);
  await assert.rejects(exportScoreMidi(score),/no adjacent note/);
  const result=await editor.apply(parseScoreEdits([swap('0','1')]),0);
  assert.deepEqual(await exportScoreMidi(result.document,{layoutId:'solo'}),before);await assert.rejects(exportScoreMidi(result.document),/no adjacent note/);
  assert.equal(parseMusicXml(result.document.xml).getElementsByTagName('part')[1]!.toString(),xml.getElementsByTagName('part')[1]!.toString());
  assert.equal(views(result.document).find(n=>n.id==='upper')!.voice,'2');assert.deepEqual(await editor.undo(1),{...score,revision:2});assert.equal((await editor.redo(2)).xml,result.document.xml);
});

test('a local grace failure is retained only while its actual group and donor dependencies stay untouched',async()=>{
  const score=rawScore(rawNote('upper')+'<backup><duration>1</duration></backup>'+rawGrace('following').replace('<staff>1</staff>','<staff>2</staff>')),editor=await createScoreEditor(score);
  const result=await editor.apply(parseScoreEdits([swap('0','1')]),0);assert.equal(result.document.revision,1);assert.equal(views(result.document).find(n=>n.id==='grace')!.voice,'1');
  const touched=await createScoreEditor(score);await assert.rejects(touched.apply(parseScoreEdits([swap('0','1',[2])]),0),/grace/);assert.deepEqual(touched.snapshot(),score);
  const borrowed=rawScore(rawNote('donor')+rawGrace().replace('25','150')+'<forward><duration>1</duration></forward>'),donor=await createScoreEditor(borrowed);
  await assert.rejects(donor.apply(parseScoreEdits([swap('0','1')]),0),/grace/);assert.deepEqual(donor.snapshot(),borrowed);
});

test('shared make-time failures and affected Fine remain strict across otherwise independent parts',async()=>{
  const base=independentGraceScore(),shared=importScoreDocument(base.xml.replace('steal-time-following="25"','make-time="1" steal-time-following="25"'));
  const editor=await createScoreEditor(shared);await assert.rejects(editor.apply(parseScoreEdits([swap('0','1')]),0),/make-time|stolen-time/);assert.deepEqual(editor.snapshot(),shared);
});

test('a terminal direction endpoint requires a following written position before a half-open exchange can include it',async()=>{
  const body=rawDirection('begin','<pedal id="ps" type="start"/>')+rawNote('whole',4)+rawDirection('end','<pedal id="pe" type="stop"/>'),score=rawScore(body),editor=await createScoreEditor(score);
  await assert.rejects(editor.apply(parseScoreEdits([swap()]),0),/pedal.*Piano.*staff 1.*Beat 5.*following measure/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
  const extended=rawScore(body+'</measure><measure number="2">'+rawNote('next',1,'3')),next=await createScoreEditor(extended),command=swap();command.range.end={partId:'P',measureIndex:1,offset:'1'};
  const result=await next.apply(parseScoreEdits([command]),0);assert.deepEqual(rawSpans(result.document),rawSpans(extended));assert.deepEqual(await midi(result.document),await midi(extended));
});

test('fixed preview tickets revalidate actual part dependencies when staves change and restore after failure',()=>{
  const score=independentGraceScore(),xml=parseMusicXml(score.xml),index=indexMusicXml(xml),preview=createVoiceExchangePreview(index),good=parseScoreEdits([swap('0','1')])[0]!;
  if(good.type!=='swap-voices')throw Error();
  const bad={...good,range:{...good.range,staves:[{partId:'Q',staff:1}]}};
  for(let i=0;i<3;i++) {assert.deepEqual(preview.inspect(good),createVoiceExchangePreview(index).inspect(good));assert.throws(()=>preview.inspect(bad),/grace/);}
  assert.equal(xml.toString(),parseMusicXml(score.xml).toString());
});

for(const mark of ['<damp/>','<other-direction>Switch manual</other-direction>','<symbol>coda</symbol>','<eyeglasses/>'])test(`native ${mark} keeps its written anchor when combined with a reset persistent mark`,async()=>{
  for(const mixed of [false,true]) {
    const direction='<direction id="mark"><direction-type>'+mark+'</direction-type>'+(mixed?'<direction-type><dynamics><p/></dynamics></direction-type>':'')+'<voice>1</voice></direction>',reset='<direction><direction-type><dynamics><ff/></dynamics></direction-type></direction>';
    const score=rawScore(direction+reset+rawNote('upper')+'<backup><duration>1</duration></backup>'+rawNote('lower',1,'3',2,'F')),editor=await createScoreEditor(score),before=await midi(score);
    const result=await editor.apply(parseScoreEdits([swap('0','1')]),0),xml=parseMusicXml(result.document.xml),original=parseMusicXml(score.xml);
    assert.equal(childText(xml.getElementById('mark')!,'voice'),'2');assert.deepEqual(views(result.document).map(n=>n.voice),['2','3']);assert.deepEqual(await midi(result.document),before);
    child(xml.getElementById('mark')!,'voice')!.textContent='1';assert.equal(xml.getElementById('mark')!.toString(),original.getElementById('mark')!.toString());
    assert.equal((await editor.undo(1)).xml,score.xml);assert.equal((await editor.redo(2)).xml,result.document.xml);
    if(mixed) {
      const delayed=rawScore(direction+reset+'<forward><duration>1</duration></forward>'+rawNote('later')),other=await createScoreEditor(delayed);
      await assert.rejects(other.apply(parseScoreEdits([swap('1','2')]),0),/voice direction/);assert.deepEqual(other.snapshot(),delayed);
    }
  }
});

for(const kind of ['dynamics','pedal'] as const)test(`a staffless ${kind} with no owner evidence requires an explicit complete staff choice`,async()=>{
  const tail=kind==='dynamics'?rawDirection('start','<dynamics><ff/></dynamics>','')+'<forward><duration>2</duration></forward>':rawDirection('start','<pedal id="s" type="start" line="yes"/>','')+'<forward><duration>1</duration></forward>'+rawDirection('stop','<pedal id="e" type="stop" line="yes"/>','')+'<forward><duration>1</duration></forward>';
  for(const earlier of [false,true]) {
    const score=rawScore((earlier?rawNote('earlier'):'')+tail),editor=await createScoreEditor(score),end=earlier?'3':'2';
    await assert.rejects(editor.apply(parseScoreEdits([swap('0',end)]),0),/all staves.*Piano.*Beat/);assert.deepEqual(editor.snapshot(),score);assert.equal(editor.canUndo,false);
    const result=await editor.apply(parseScoreEdits([swap('0',end,[1,2])]),0);assert.equal(childText(parseMusicXml(result.document.xml).getElementById('start')!,'voice'),'2');
    if(kind==='pedal') {assert.equal(childText(parseMusicXml(result.document.xml).getElementById('stop')!,'voice'),'2');assert.deepEqual(rawSpans(result.document),rawSpans(score));}
    assert.deepEqual(await midi(result.document),await midi(score));assert.equal((await editor.undo(1)).xml,score.xml);
  }
});

test('an overridden written dynamic keeps its unique staff anchor while known lower-staff directions remain independent',async()=>{
  const start=rawDirection('mark','<dynamics><p/></dynamics>',''),reset='<direction><direction-type><dynamics><ff/></dynamics></direction-type></direction>';
  for(const staff of [1,2]) {
    const score=rawScore(start+reset+rawNote('anchor',1,'1',staff)+(staff===2?rawNote('upper'):'')),editor=await createScoreEditor(score);
    const result=await editor.apply(parseScoreEdits([swap('0',staff===1?'1':'2')]),0);
    assert.equal(childText(parseMusicXml(result.document.xml).getElementById('mark')!,'voice'),staff===1?'2':'1');
    assert.equal(views(result.document).find(n=>n.id==='anchor')!.voice,staff===1?'2':'1');assert.deepEqual(await midi(result.document),await midi(score));
  }
});

test('a silent native span uses its explicit endpoint staff as ownership evidence',async()=>{
  const score=rawScore(rawDirection('start','<pedal id="s" type="start" line="yes"/>','')+'<forward><duration>1</duration></forward>'+rawDirection('stop','<pedal id="e" type="stop" line="yes"/>','1')+'<forward><duration>1</duration></forward>');
  assert.equal(rawSpans(score).length,1);
  const other=await createScoreEditor(score),noop=await other.apply(parseScoreEdits([swap('0','2',[2])]),0);assert.deepEqual(noop.document,score);
  const editor=await createScoreEditor(score),result=await editor.apply(parseScoreEdits([swap('0','2',[1])]),0);assert.deepEqual(rawSpans(result.document),rawSpans(score));
  const xml=parseMusicXml(result.document.xml);assert.equal(childText(xml.getElementById('start')!,'voice'),'2');assert.equal(childText(xml.getElementById('stop')!,'voice'),'2');assert.deepEqual(await midi(result.document),await midi(score));
});

test('composite native span carriers propagate explicit staff evidence through their complete endpoint component',async()=>{
  const start=rawDirection('left','<pedal id="s1" number="1" type="start" line="yes"/>',''),
    middle='<direction id="middle"><direction-type><pedal id="e1" number="1" type="stop" line="yes"/></direction-type><direction-type><pedal id="s2" number="2" type="start" line="yes"/></direction-type><voice>1</voice></direction>',
    stop=rawDirection('right','<pedal id="e2" number="2" type="stop" line="yes"/>','1'),gap='<forward><duration>1</duration></forward>';
  const score=rawScore(start+gap+middle+gap+stop+gap);assert.equal(rawSpans(score).length,2);
  const other=await createScoreEditor(score);assert.deepEqual((await other.apply(parseScoreEdits([swap('0','3',[2])]),0)).document,score);
  const editor=await createScoreEditor(score),result=await editor.apply(parseScoreEdits([swap('0','3',[1])]),0),xml=parseMusicXml(result.document.xml);
  for(const id of ['left','middle','right'])assert.equal(childText(xml.getElementById(id)!,'voice'),'2');
  assert.deepEqual(rawSpans(result.document),rawSpans(score));assert.deepEqual(await midi(result.document),await midi(score));
});

for (const stopInstrument of ['A','B']) test(`a sounding cross-staff percussion tie keeps its native members with stop instrument ${stopInstrument}`, async () => {
  const source = parseMusicXml(readFileSync(new URL('./support/shared-drum-tie.musicxml', import.meta.url), 'utf8'));
  source.getElementById('B1')!.getElementsByTagName('instrument')[0]!.setAttribute('id', stopInstrument);
  const original = importScoreDocument(source.toString()), editor = await createScoreOwnerEditor(original);
  const command = (staves: number[]) => {
    const edit = swap('0','1',staves);
    edit.range.end.measureIndex = 1;
    return parseScoreEdits([edit])[0]!;
  };
  const upper = command([1]), both = command([1,2]);
  if (upper.type !== 'swap-voices' || both.type !== 'swap-voices') throw Error();
  const preview = createVoiceExchangePreview(indexMusicXml(parseMusicXml(original.xml)));
  assert.throws(() => preview.inspect(upper), /complete tie/);
  await assert.rejects(editor.apply([upper],0), /complete tie/);
  assert.deepEqual(editor.snapshot(), original); assert.equal(editor.canUndo,false);
  assert.deepEqual(preview.inspect(both).selection, ['A0','B1']);
  const full = await editor.apply([both],0);
  assert.deepEqual(await exportScoreMidi(full.document), await exportScoreMidi(original));
  const velocity = {type:'set-note-velocity' as const,noteId:'B1',velocity:111};
  await editor.apply([velocity],1);
  assert.deepEqual(editor.documentView().noteVelocities,{A0:111,B1:111});
  const {projectScoreNotes} = await import('../../src/score/note-performance.js');
  const played = (await projectScoreNotes(editor.snapshot())).notes;
  assert.deepEqual(played.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity]),[[38,'0','2',111]]);
});

function parallelDrumTies() {
  const xml = parseMusicXml(readFileSync(new URL('./support/shared-drum-tie.musicxml',import.meta.url),'utf8'));
  const appendPeer = (id:string, otherId:string, step:string) => {
    const original = xml.getElementById(id)!, measure = original.parentNode!;
    const backup = xml.createElement('backup'), duration = xml.createElement('duration');
    duration.textContent = '1'; backup.appendChild(duration); measure.appendChild(backup);
    const peer = original.cloneNode(true) as typeof original;
    peer.setAttribute('id',otherId); peer.getElementsByTagName('voice')[0]!.textContent = '2';
    peer.getElementsByTagName('display-step')[0]!.textContent = step; measure.appendChild(peer);
  };
  appendPeer('A0','second-head','E'); appendPeer('B1','second-tail','F');
  return xml;
}
test('a voice exchange cannot reassign two simultaneous sounding ties to each other’s release', async () => {
  const xml=parallelDrumTies();
  const original=importScoreDocument(xml.toString()),editor=await createScoreOwnerEditor(original);
  const releases=swap('0','1',[1,2]);releases.range.start.measureIndex=1;releases.range.end.measureIndex=1;
  await assert.rejects(editor.apply(parseScoreEdits([releases]),0),/complete tie/);
  assert.deepEqual(editor.snapshot(),original);
});

test('same-key drum ties on separate repeat passes retain the actual owners on each pass',async()=>{
  const xml=parallelDrumTies();
  for(const [id,staff,pass] of [['A0','1','2'],['B1','1','2'],['second-head','2','1'],['second-tail','2','1']] as const) {
    const n=xml.getElementById(id)!;
    n.setAttribute('time-only',pass);
    n.getElementsByTagName('staff')[0]!.textContent=staff;
    n.getElementsByTagName('voice')[0]!.textContent='1';
  }
  const barline=xml.createElement('barline'),repeat=xml.createElement('repeat');
  barline.setAttribute('location','right');repeat.setAttribute('direction','backward');
  barline.appendChild(repeat);xml.getElementsByTagName('measure')[1]!.appendChild(barline);
  const upper=swap('0','1',[1]);upper.range.end.measureIndex=1;
  const original=importScoreDocument(xml.toString()),editor=await createScoreOwnerEditor(original);
  const {projectScoreNotes}=await import('../../src/score/note-performance.js');
  assert.deepEqual((await projectScoreNotes(original)).notes.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction()]),[[38,'0','2'],[38,'2','4']]);
  const result=await editor.apply(parseScoreEdits([upper]),0);
  assert.deepEqual(await exportScoreMidi(result.document),await exportScoreMidi(original));
  xml.getElementById('B1')!.getElementsByTagName('staff')[0]!.textContent='2';
  const crossing=importScoreDocument(xml.toString()),other=await createScoreOwnerEditor(crossing);
  await assert.rejects(other.apply(parseScoreEdits([upper]),0),/complete tie/);
  assert.deepEqual(other.snapshot(),crossing);
});

function drumExchange(partId:string, staves:number[], lastMeasure=1) {
  const command=swap('0','1',staves);
  command.range.start.partId=partId;command.range.end.partId=partId;command.range.end.measureIndex=lastMeasure;
  command.range.staves=staves.map(staff=>({partId,staff}));
  const parsed=parseScoreEdits([command])[0]!;
  if(parsed.type!=='swap-voices')throw Error();
  return parsed;
}
test('inherited MIDI channels protect native sounding ties in leaf, source and projected part views',async()=>{
  const score=await recordedDrumTies('inherited');assert.ok(score.version===2);
  const project=projectFromLeaf(score),sourceId=project.sources[0]!.id;
  for(const scope of ['leaf','source','project'] as const) {
    const e=await createScoreOwnerEditor(scope==='leaf'?score:project);
    const source=scope==='source'?sourceId:undefined,view=e.documentView(source),idx=indexMusicXml(parseMusicXml(view.xml));
    const head=[...idx.notes.values()].find(n=>n.view.id.endsWith('A0'))!.view;
    const tail=[...idx.notes.values()].find(n=>n.view.id.endsWith('B1'))!.view;
    const partial=drumExchange(head.partId,[1]),whole=drumExchange(head.partId,[1,2]);
    assert.deepEqual([view.soundTieSources?.[head.id],view.soundTieSources?.[tail.id]],[9,9]);
    const preview=createVoiceExchangePreview(idx,view.soundTieSources);assert.throws(()=>preview.inspect(partial),/complete tie/);
    const original=e.snapshot(),bytes=await exportScoreMidi(original),work=source?{sourceId:source}:{};
    await assert.rejects(e.apply([partial],0,work),/complete tie/);assert.deepEqual(e.snapshot(),original);
    assert.ok(preview.inspect(whole).selection?.includes(tail.id));
    const result=await e.apply([whole],0,work);assert.deepEqual(await exportScoreMidi(result.document),bytes);
    await e.apply([{type:'set-note-velocity',noteId:tail.id,velocity:111}],1,work);
    assert.equal(e.documentView(source).noteVelocities?.[head.id],111);
    const {projectScoreNotes}=await import('../../src/score/note-performance.js');
    const played=(await projectScoreNotes(e.snapshot())).notes;
    assert.deepEqual(played.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity]),[[38,'0','2',111],[70,'2','3',66]]);
  }
});
for(const muted of [true,false])test('bound Clip fragments keep their own performance during a native tie exchange, muted='+muted,async()=>{
  const score=await recordedDrumTies('captured');assert.ok(score.version===2);
  for(const group of score.groups)if(group.kind==='clip')for(const source of group.sources) {
    source.muted=muted;
    if(!muted)source.pitch=40;
  }
  if(!muted) {
    const xml=parseMusicXml(score.xml);
    for(const {noteId} of score.bindings)xml.getElementById(noteId)!.getElementsByTagName('step')[0]!.textContent='E';
    score.xml=xml.toString();
  }
  const recordedIds=new Set(score.bindings.map(b=>b.source.sourceId));
  const e=await createScoreOwnerEditor(score),view=e.documentView(),idx=indexMusicXml(parseMusicXml(view.xml));
  const part=idx.view.parts[0]!.id,cmd=drumExchange(part,[1]),preview=createVoiceExchangePreview(idx,view.soundTieSources);
  assert.deepEqual(Object.keys(view.soundTieSources!).sort(),score.bindings.map(b=>b.noteId).sort());
  assert.ok(Object.values(view.soundTieSources!).every(s=>s==='recorded'));
  assert.throws(()=>preview.inspect(drumExchange(part,[2],0)),/complete tie/);
  assert.deepEqual(preview.inspect(cmd).selection,['A0','B1']);
  const {projectScoreNotes}=await import('../../src/score/note-performance.js');
  const bytes=await exportScoreMidi(score),sound=await projectScoreNotes(score),bound=await projectLinkedClip(score,'clip',part);
  const result=await e.apply([cmd],0);assert.ok(result.document.version===2);
  assert.deepEqual(result.document.bindings,score.bindings);assert.deepEqual(result.document.groups,score.groups);
  assert.deepEqual(await exportScoreMidi(result.document),bytes);assert.deepEqual(await projectScoreNotes(result.document),sound);
  assert.deepEqual(await projectLinkedClip(result.document,'clip',part),bound);
  assert.deepEqual(bound.filter(n=>recordedIds.has(n.id)).map(n=>[n.pitch,n.velocity,n.probability,n.releaseVelocity,n.muted]),[[muted?38:40,74,.2,41,muted]]);
  const velocity=await e.apply([{type:'set-note-velocity',noteId:'B1',velocity:111}],1);
  assert.deepEqual(e.documentView().noteVelocities,{A0:111,B1:111});
  assert.ok(velocity.document.version===2);
  const after=await projectLinkedClip(velocity.document,'clip',part);
  assert.deepEqual(after.filter(n=>recordedIds.has(n.id)),bound.filter(n=>recordedIds.has(n.id)));assert.equal(after.find(n=>!recordedIds.has(n.id))!.velocity,111);
});

test('named parts expose only their own visible tie ownership when two sources reuse local note IDs',async()=>{
  const drums=await recordedDrumTies('inherited'),captured=await recordedDrumTies('captured');assert.ok(drums.version===2 && captured.version===2);
  const editor=await createScoreOwnerEditor(appendScoreSource(drums,captured)),full=editor.documentView(),idx=indexMusicXml(parseMusicXml(full.xml));
  const parts=idx.view.parts.map(p=>p.id);assert.equal(parts.length,2);
  const layouts=parts.map((id,i)=>({id:'part-'+i,name:'Study '+i,partIds:[id]}));
  await editor.apply(layouts.map(layout=>({type:'set-layout' as const,layout})),0);
  const {projectScoreLayout}=await import('../../src/score/layout-xml.js');
  for(const [i,layout] of layouts.entries()){
    const host=editor.documentView(undefined,'written',layout.id),local=projectScoreLayout(editor.documentView(),layouts,layout.id);
    const displayed=indexMusicXml(parseMusicXml(host.xml)),visible=new Set(displayed.notes.keys());
    assert.deepEqual(local.soundTieSources,host.soundTieSources);
    assert.ok(Object.keys(host.soundTieSources!).every(id=>visible.has(id)));
    assert.deepEqual(Object.values(host.soundTieSources!),i===0?[9,9]:['recorded','recorded']);
    const preview=createVoiceExchangePreview(displayed,host.soundTieSources),partial=drumExchange(layout.partIds[0]!,[1]);
    if(i===0)assert.throws(()=>preview.inspect(partial),/complete tie/);
    else assert.equal(preview.inspect(partial).selection?.length,2);
  }
});

test('project meter cuts recover the recording for each visible tie head and preserve the performed sources',async()=>{
  const project = await meterCutDrumTies();
  const editor=await createScoreOwnerEditor(project),src=project.sources[0]!;
  assert.ok(src.document.version===2);
  const sourceId=src.document.bindings[0]!.noteId, native=indexMusicXml(parseMusicXml(editor.documentView(src.id).xml));
  assert.equal(child(native.notes.get(sourceId)!.element,'tie'),undefined);
  assert.equal(editor.documentView(src.id).soundTieSources,undefined);
  const view=editor.documentView(),index=indexMusicXml(parseMusicXml(view.xml)),part=index.view.parts[0]!.id;
  const recorded=[...index.notes.values()].filter(n=>n.view.staff===2 && !!child(n.element,'tie')).map(n=>n.view.id);
  assert.equal(recorded.length,2);assert.notEqual(recorded[0],recorded[1]);
  assert.deepEqual(view.soundTieSources,Object.fromEntries(recorded.map(id=>[id,'recorded'])));
  const named=editor.documentView(undefined,'written','kit');assert.deepEqual(named.soundTieSources,view.soundTieSources);
  const cmd=drumExchange(part,[1]);
  for(const shown of [view,named]){
    const picked=createVoiceExchangePreview(indexMusicXml(parseMusicXml(shown.xml)),shown.soundTieSources).inspect(cmd);
    assert.deepEqual(picked.selection,[...index.notes.values()].filter(n=>n.view.staff===1).map(n=>n.view.id));
  }
  const {projectScoreNotes,scorePerformanceIdentity}=await import('../../src/score/note-performance.js');
  const midi=await exportScoreMidi(project),linked=await projectLinkedClip(src.document,'clip',native.view.parts[0]!.id);
  const saved=await editor.apply([cmd],project.revision);assert.ok(saved.document.version===3);
  assert.deepEqual(await exportScoreMidi(saved.document),midi);
  const {notes}=await projectScoreNotes(saved.document);
  assert.deepEqual(notes.filter(n=>!n.muted).map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity]),[[38,'0','2',90]]);
  const groupId=`${project.occurrences[0]!.id}:${src.document.bindings[0]!.source.groupId}`;
  assert.deepEqual(notes.filter(n=>n.muted).map(n=>({
    identity:scorePerformanceIdentity(n.id),pitch:n.pitch,start:n.start.toFraction(),end:n.end.toFraction(),
    velocity:n.velocity,releaseVelocity:n.releaseVelocity,muted:n.muted,probability:n.probability,velocityDeviation:n.velocityDeviation,
  })),[{
    identity:{groupId,noteId:'clip-note-1'},pitch:38,start:'0',end:'2',
    velocity:74,releaseVelocity:41,muted:true,probability:0.2,velocityDeviation:undefined,
  }]);
  const leaf=saved.document.sources[0]!.document;
  assert.deepEqual(await projectLinkedClip(leaf,'clip',native.view.parts[0]!.id),linked);
  assert.deepEqual(linked.filter(n=>n.muted).map(n=>[n.id,n.velocity,n.releaseVelocity,n.probability]),[['clip-note-1',74,41,0.2]]);
});

test('a visible tie created from an untied native note uses its own source part channel on every visit',async()=>{
  const leaf=await recordedDrumTies('inherited');assert.ok(leaf.version===2);
  const xml=parseMusicXml(leaf.xml),head=xml.getElementById('A0')!,tail=xml.getElementById('B1')!;
  const tie=child(head,'tie')!;head.removeChild(tie);
  child(head,'duration')!.textContent='2';child(head,'type')!.textContent='half';
  xml.getElementsByTagName('beats')[0]!.textContent='2';
  tail.parentNode!.parentNode!.removeChild(tail.parentNode!);
  const project=projectFromLeaf({...leaf,xml:xml.toString()}),visit=project.occurrences[0]!;
  project.occurrences.push({...visit,id:'second-visit',at:'3'});
  const editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  assert.equal(editor.documentView(visit.sourceId).soundTieSources,undefined);
  const view=editor.documentView(),index=indexMusicXml(parseMusicXml(view.xml));
  const visible=[...index.notes.values()].filter(n=>n.view.kind==='unpitched' && child(n.element,'tie'));
  assert.equal(visible.length,4);assert.equal(new Set(visible.map(n=>n.view.partId)).size,2);
  assert.deepEqual(view.soundTieSources,Object.fromEntries(visible.map(n=>[n.view.id,9])));
});
for (const kind of ['inherited','captured'] as const)
  test('cropping out the other half of a tie omits its view routing for '+kind,async()=>{
    const origin=await recordedDrumTies(kind);assert.ok(origin.version===2);
    for(const [start,end] of [['0','1'],['1','2']] as const){
      const project=projectFromLeaf(origin);
      Object.assign(project.occurrences[0]!,{sourceStart:start,sourceEnd:end});
      const editor=await createScoreOwnerEditor(project),full=editor.documentView(),idx=indexMusicXml(parseMusicXml(full.xml));
      assert.ok(idx.view.notes.some(n=>n.kind!=='rest'));assert.ok([...idx.notes.values()].every(n=>!child(n.element,'tie')));
      assert.equal(full.soundTieSources,undefined);
      const drums=idx.view.notes.filter(n=>n.kind==='unpitched');assert.ok(drums.length);
      assert.ok(drums.every(n=>full.noteVelocities?.[n.id]===90));
      assert.ok(editor.documentView(project.sources[0]!.id).soundTieSources);
      await editor.apply([{type:'set-layout',layout:{id:'part',name:'Kit',partIds:[idx.view.parts[0]!.id]}}],0);
      assert.equal(editor.documentView(undefined,'written','part').soundTieSources,undefined);
    }
  });
