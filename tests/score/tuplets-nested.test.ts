import assert from 'node:assert/strict';
import test from 'node:test';
import {createScoreDocument, importScoreDocument, inspectScoreDocument} from '../../src/score/document.js';
import {createScoreEditor} from '../../src/score/editor.js';
import {markedTuplets} from '../../src/score/rhythm-tuplets.js';
import {indexMusicXml} from '../../src/score/index.js';
import {parseMusicXml} from '../../src/score/xml.js';

const position={partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
const eighth={value:'eighth',dots:0} as const;
const blank=()=>createScoreDocument({title:'Groups',parts:[{id:'P',name:'Part',presetId: 'treble-staff'}],measures:2,meter:{beats:4,beatType:4}});
test('nested creation, entry and independent ratio edits retain both bracket identities', async()=>{
  const editor=await createScoreEditor(blank());
  const groups=()=>markedTuplets(indexMusicXml(parseMusicXml(editor.snapshot().xml)).notes.values());
  const outer=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  const inner=(await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  assert.equal(groups().get(inner)?.view.parentId,outer);
  const entry=await editor.apply([{type:'insert-event',position,duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}},{kind:'pitched',pitch:{step:'E',octave:4}}]}}],2);
  assert.equal(entry.cursor?.offset,'2/15');
  const pitches=()=>inspectScoreDocument(editor.snapshot()).notes.filter(n=>n.kind==='pitched').map(n=>[n.id,n.duration]);
  await editor.apply([{type:'edit-tuplet',tupletId:inner,change:{kind:'ratio',actual:5,normal:2}}],3);
  assert.deepEqual(pitches(),entry.selection.map(id=>[id,'2/25']));
  await editor.apply([{type:'edit-tuplet',tupletId:outer,change:{kind:'ratio',actual:6,normal:4}}],4);
  assert.deepEqual(pitches(),entry.selection.map(id=>[id,'1/15']));
  await editor.apply([{type:'edit-tuplet',tupletId:outer,change:{kind:'dissolve'}}],5);
  assert.deepEqual(pitches(),entry.selection.map(id=>[id,'1/10']));
  assert.ok(groups().get(inner)); assert.equal(groups().get(inner)?.view.parentId,undefined);
  await editor.undo(6);
  await editor.apply([{type:'edit-tuplet',tupletId:inner,change:{kind:'dissolve'}}],editor.snapshot().revision);
  assert.ok(groups().get(outer)); assert.equal(groups().has(inner),false);
  assert.deepEqual(pitches(),entry.selection.map(id=>[id,'1/6']));
});
test('cross-measure triplet entry, resize and reopen retain exact beat positions',async()=>{
  const editor=await createScoreEditor(blank());
  const start={...position,offset:'3'};
  const opened=await editor.apply([{type:'create-tuplet',position:start,actual:3,normal:2,unit:{value:'quarter',dots:0}}],0);
  let cursor=opened.cursor!;
  for(let i=0;i<3;i++)cursor=(await editor.apply([{type:'insert-event',position:cursor,duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],1+i)).cursor!;
  assert.deepEqual(cursor,{...position,measureIndex:1,offset:'1'});
  const {parseMidi}=await import('midi-file');
  const {exportScoreMidi}=await import('../../src/score/midi-export.js');
  const midi=parseMidi(await exportScoreMidi(editor.snapshot()));
  let tick=0;
  const timing=midi.tracks.find(track=>track.some(e=>e.type==='noteOn'))!.flatMap(e=>{
    tick+=e.deltaTime; return e.type==='noteOn' || e.type==='noteOff' ? [tick*3/midi.header.ticksPerBeat!] : [];
  });
  assert.deepEqual(timing,[9,11,11,13,13,15]);
  const reopened=await createScoreEditor(importScoreDocument(editor.snapshot().xml));
  await reopened.apply([{type:'edit-tuplet',tupletId:opened.tupletSelection!,change:{kind:'ratio',actual:4,normal:2}}],reopened.snapshot().revision);
  assert.deepEqual(inspectScoreDocument(reopened.snapshot()).notes.filter(n=>n.kind==='pitched').map(n=>[n.at,n.duration]),[['3','1/2'],['7/2','1/4'],['15/4','1/4'],['4','1/2']]);
});

test('parallel same-number brackets keep each staff independent during input and nested creation',async()=>{
  const score=createScoreDocument({title:'Piano',parts:[{id:'P',name:'P',presetId: 'piano'}],measures:1,meter:{beats:4,beatType:4}});
  const editor=await createScoreEditor(importScoreDocument(score.xml.replaceAll('<voice>2</voice>','<voice>1</voice>')));
  const group=async(staff:number,actual:number)=> (await editor.apply([{type:'create-tuplet',position:{...position,staff},actual,normal:2,unit:eighth}],editor.snapshot().revision)).tupletSelection!;
  const lower=await group(2,3),upper=await group(1,5);
  const before=()=>markedTuplets(indexMusicXml(parseMusicXml(editor.snapshot().xml)).notes.values());
  const lowerIds=before().get(lower)!.view.noteIds;
  await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],2);
  const entry=await editor.apply([{type:'insert-event',position,duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'F',octave:4}}]}}],3);
  assert.equal(entry.cursor?.offset,'1/15');
  const groups=before();
  assert.deepEqual(groups.get(lower)?.view.noteIds,lowerIds);
  assert.equal(groups.get(lower)?.view.depth,0);
  assert.ok(groups.get(upper)?.view.canReshape);
  assert.deepEqual(groups.get(lower)?.notes.map(n=>n.view.staff),[2,2,2]);
});

test('retiming restores the grace to its principal and keeps authored ratio markup and lyrics',async()=>{
  const seed=await createScoreEditor(blank());
  const gid=(await seed.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  const entry=await seed.apply([{type:'insert-event',position:{...position,offset:'2/5'},duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],1);
  const head=entry.selection[0]!;
  await seed.apply([{type:'insert-annotation',annotation:{kind:'grace',noteId:head,pitch:{step:'C',octave:4},style:'acciaccatura'}}],2);
  const xml=parseMusicXml(seed.snapshot().xml),source=xml.getElementById(head)!;
  const lyric=xml.createElement('lyric'),word=xml.createElement('text');word.textContent='flow';lyric.appendChild(word);source.appendChild(lyric);
  source.getElementsByTagName('actual-notes')[0]!.appendChild(xml.createComment('engraver'));
  const editor=await createScoreEditor(importScoreDocument(xml.toString()));
  await editor.apply([{type:'edit-tuplet',tupletId:gid,change:{kind:'ratio',actual:6,normal:4}}],editor.snapshot().revision);
  const index=indexMusicXml(parseMusicXml(editor.snapshot().xml));
  const grace=index.annotations.annotations.find(n=>n.view.kind==='grace')!.view;
  assert.ok(grace.kind==='grace');assert.equal(grace.noteId,head);
  assert.equal(index.notes.get(grace.graceNoteId)?.view.at,'1/3');
  assert.equal(index.notes.get(head)?.element.getElementsByTagName('text')[0]?.textContent,'flow');
  assert.equal(index.notes.get(head)?.element.getElementsByTagName('actual-notes')[0]?.lastChild?.nodeValue,'engraver');
});

test('imported dotted actual units and different normal units survive a ratio change and nested edits',async()=>{
  const mark='<tuplet id="imported" type="start"><tuplet-actual><tuplet-number>3</tuplet-number><tuplet-type>eighth</tuplet-type><tuplet-dot/></tuplet-actual><tuplet-normal><tuplet-number>2</tuplet-number><tuplet-type>quarter</tuplet-type></tuplet-normal></tuplet>';
  const rest=(bracket:string)=>'<note><rest/><duration>6</duration><voice>1</voice><type>eighth</type><dot/><time-modification><actual-notes>9</actual-notes><normal-notes>8</normal-notes></time-modification>'+bracket+'</note>';
  const xml='<score-partwise><part-list><score-part id="P"><part-name>Part</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>9</divisions></attributes>'+rest('<notations>'+mark+'</notations>')+rest('')+rest('<notations><tuplet type="stop"/></notations>')+'<note><rest/><duration>18</duration><voice>1</voice></note></measure></part></score-partwise>';
  const editor=await createScoreEditor(importScoreDocument(xml));
  const groups=()=>markedTuplets(indexMusicXml(parseMusicXml(editor.snapshot().xml)).notes.values());
  assert.equal(groups().get('imported')?.localRatio?.toFraction(),'8/9');
  await editor.apply([{type:'edit-tuplet',tupletId:'imported',change:{kind:'ratio',actual:4,normal:2}}],0);
  const group=groups().get('imported')!;
  assert.equal(group.localRatio?.toFraction(),'2/3');assert.equal(group.view.canReshape,true);
  assert.deepEqual(group.notes.map(n=>[n.view.at,n.view.duration]),[['0','1/2'],['1/2','1/2'],['1','1/2'],['3/2','1/2']]);
  const inner=(await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  assert.equal(groups().get(inner)?.view.parentId,'imported');
  assert.deepEqual(groups().get(inner)?.notes.map(n=>n.view.duration),['1/9','1/9','1/9']);
});

test('clipboard carries the complete nested tree and its effective rhythm into an empty bar',async()=>{
  const editor=await createScoreEditor(blank());
  const outer=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1);
  const head=(await editor.apply([{type:'insert-event',position,duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'F',octave:4}}]}}],2)).selection[0]!;
  const text=editor.prepareClipboard([head],head,3).text;
  const result=await editor.pasteClipboard(text,{...position,measureIndex:1},undefined,3);
  const groups=markedTuplets(indexMusicXml(parseMusicXml(result.document.xml)).notes.values());
  const pasted=[...groups.values()].filter(g=>g.notes[0]?.view.measureIndex===1);
  assert.equal(pasted.length,2); assert.ok(pasted.every(g=>g.view.canReshape));
  const parent=pasted.find(g=>g.view.depth===0)!;assert.notEqual(parent.view.id,outer);
  assert.deepEqual(parent.notes.map(n=>n.view.duration),['2/15','2/15','2/15','2/5','2/5','2/5','2/5']);
  assert.deepEqual(result.selection.map(id=>inspectScoreDocument(result.document).notes.find(n=>n.id===id)?.at),['4']);
});

test('nested rest input, set-duration and insert mode use the written member ratio', async()=>{
  const editor=await createScoreEditor(blank());
  const outer=(await editor.apply([{type:'insert-event',position:{...position,measureIndex:1,offset:'1'},duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'G',octave:4}}]}},{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  const inner=(await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  const rest=await editor.apply([{type:'insert-event',position,duration:{value:'16th',dots:0},content:{kind:'rest'}}],2);
  const shorten=await editor.apply([{type:'set-duration',noteIds:rest.selection,duration:{value:'32nd',dots:0}}],3);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(n=>n.id===shorten.selection[0])?.duration,'1/15');
  const inserted=await editor.apply([{type:'insert-event',insertion:{scope:'voice'},position,duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],4);
  assert.equal(inserted.cursor?.offset,'2/15');
  const groups=markedTuplets(indexMusicXml(parseMusicXml(editor.snapshot().xml)).notes.values());
  assert.equal(groups.get(inner)?.view.parentId,outer);
  assert.equal(groups.get(inner)?.notes[0]?.view.id,inserted.selection[0]);
  const outside=inspectScoreDocument(editor.snapshot()).notes.find(n=>n.midiPitch===67)!;
  for(const id of [inner,outer]){
    const fresh=await createScoreEditor(editor.snapshot());
    assert.equal(groups.get(id)?.view.canReshape,true);
    const changed=await fresh.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'ratio',actual:id===inner?5:6,normal:id===inner?2:4}}],fresh.snapshot().revision);
    const first=()=>inspectScoreDocument(fresh.snapshot()).notes.find(n=>n.id===inserted.selection[0])!;
    assert.equal(first().duration,id===inner?'2/25':'1/9');
    const dissolved=await fresh.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'dissolve'}}],changed.document.revision);
    assert.equal(first().duration,id===inner?'1/5':'1/6');
    assert.deepEqual(inspectScoreDocument(fresh.snapshot()).notes.find(n=>n.id===outside.id),outside);
    assert.equal((await fresh.undo(dissolved.document.revision)).xml,changed.document.xml);
  }
});

test('nested Clip retiming preserves the raw attack and release residuals and expression',async()=>{
  const {importClipScore}=await import('../../src/score/clip-source.js');
  const {clipEndpointResiduals}=await import('../../src/score/clip-validation.js');
  const {clipGroup}=await import('./support/performance.js');
  const seed=await createScoreEditor(blank());
  await seed.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0);
  const inner=(await seed.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  const head=(await seed.apply([{type:'insert-event',position:{...position,offset:'2/15'},duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],2)).selection[0]!;
  const score=importScoreDocument(seed.snapshot().xml);
  const imported=await importClipScore([{pitch:62,startTime:.14,duration:.14,velocity:87,releaseVelocity:43,probability:.8,velocityDeviation:2,muted:true}],{title:'Performance',sourceEndBeat:8});
  const backing=imported.group;
  const local=[{noteId:head,sourceId:backing.sources[0]!.id}];
  backing.endpointResiduals=clipEndpointResiduals(backing.sources,backing.sourceOrigin,local,indexMusicXml(parseMusicXml(score.xml)));
  const bindings=local.map(({noteId,sourceId})=>({noteId,source:{groupId:backing.id,sourceId}}));
  const editor=await createScoreEditor({...score,groups:[backing],defaults:[{partId:'P',groupId:backing.id}],bindings});
  const result=await editor.apply([{type:'edit-tuplet',tupletId:inner,change:{kind:'ratio',actual:5,normal:2}}],0);
  const after=clipGroup(result.document), source=after.sources[0]!;
  assert.deepEqual(after.endpointResiduals,backing.endpointResiduals);
  assert.deepEqual(result.document.bindings.find(b=>b.noteId===head),bindings[0]);
  assert.deepEqual({...source,startTime:0,duration:0},{...backing.sources[0],startTime:0,duration:0});
  assert.ok(Math.abs(source.startTime-13/150)<1e-9);
  assert.ok(Math.abs(source.duration-13/150)<1e-9);
  assert.deepEqual(clipGroup(await editor.undo(1)).sources,backing.sources);
});

test('clipboard keeps independent tuplets that share both boundaries and their voice number',async()=>{
  const {parseScoreClipboard}=await import('../../src/score/clipboard-validation.js');
  const doc=createScoreDocument({title:'Staff groups',parts:[{id:'P',name:'P',presetId: 'piano'}],measures:1,meter:{beats:4,beatType:4}});
  const editor=await createScoreEditor(importScoreDocument(doc.xml.replaceAll('<voice>2</voice>','<voice>1</voice>')));
  for(const staff of [1,2])await editor.apply([{type:'create-tuplet',position:{...position,staff},actual:3,normal:2,unit:eighth}],editor.snapshot().revision);
  async function pitch(staff:number,offset:string,step:'C'|'D'){
    return (await editor.apply([{type:'insert-event',position:{...position,staff,offset},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step,octave:4}}]},duration:eighth}],editor.snapshot().revision)).selection[0]!;
  }
  const a=await pitch(1,'0','C'),b=await pitch(2,'0','C');
  await pitch(2,'1/3','D');
  const fragment=parseScoreClipboard(editor.prepareClipboard([a,b],a,editor.snapshot().revision).text);
  const lane=new Map(fragment.lanes.map(l=>[l.id,l.staff]));
  assert.deepEqual(fragment.events.filter(e=>!e.structural).map(e=>[lane.get(e.segments[0]!.lane),e.tuplet?.complete]),[[1,true],[2,false]]);
});

test('a sustain crossing an inner bracket retains each written subdivision when its outer ratio changes',async()=>{
  const seed=await createScoreEditor(blank());
  const outer=(await seed.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  await seed.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1);
  const ids:string[]=[];
  for (const [offset,value] of [['4/15','16th'],['2/5','eighth']] as const) {
    ids.push((await seed.apply([{type:'insert-event',position:{...position,offset},duration:{value,dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],seed.snapshot().revision)).selection[0]!);
  }
  const {appendElement,child}=await import('../../src/score/xml.js');
  const xml=parseMusicXml(seed.snapshot().xml);
  for(const [i,id] of ids.entries()){
    const note=xml.getElementById(id)!,type=i?'stop':'start';
    appendElement(note,'tie').setAttribute('type',type);
    appendElement(child(note,'notations')??appendElement(note,'notations'),'tied').setAttribute('type',type);
  }
  const editor=await createScoreEditor(importScoreDocument(xml.toString()));
  await editor.apply([{type:'edit-tuplet',tupletId:outer,change:{kind:'ratio',actual:6,normal:4}}],0);
  const index=indexMusicXml(parseMusicXml(editor.snapshot().xml));
  const group=markedTuplets(index.notes.values()).get(outer)!;
  const copied=editor.prepareClipboard(group.view.noteIds,group.notes[0]!.view.id,editor.snapshot().revision);
  const {parseScoreClipboard}=await import('../../src/score/clipboard-validation.js'),{encodeScoreClipboard}=await import('../../src/score/clipboard-codec.js');
  const invalid=parseScoreClipboard(copied.text),tie=invalid.events.find(e=>e.segments.length===2)!;
  tie.segments[1]!.xml=tie.segments[1]!.xml.replace(/<actual-notes>[^<]+/,'<actual-notes>9');
  const before=editor.snapshot();
  await assert.rejects(editor.pasteClipboard(encodeScoreClipboard(invalid).text,{...position,measureIndex:1},undefined,before.revision),/fragment is invalid/);
  assert.deepEqual(editor.snapshot(),before);
  const pasted=await editor.pasteClipboard(copied.text,{...position,measureIndex:1},undefined,editor.snapshot().revision);
  const reindexed=indexMusicXml(parseMusicXml(pasted.document.xml));
  assert.deepEqual([...reindexed.notes.values()].filter(n=>n.view.measureIndex===1 && n.view.kind==='pitched').map(n=>[n.view.at,n.view.duration,child(n.element,'tie')?.getAttribute('type')]),[['38/9','1/9','start'],['13/3','1/3','stop']]);
  assert.deepEqual(ids.map(id=>{const n=index.notes.get(id)!;return [n.view.at,n.view.duration,child(n.element,'type')?.textContent,child(n.element,'tie')?.getAttribute('type')];}),
    [['2/9','1/9','16th','start'],['1/3','1/3','eighth','stop']]);
});

test('imported implicit bracket counts derive from written units and cumulative durations on each layer',async()=>{
  const seed=await createScoreEditor(blank());
  const outer=(await seed.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  const inner=(await seed.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  const xml=parseMusicXml(seed.snapshot().xml);
  for(const id of [inner,outer]){const bracket=xml.getElementById(id)!;while(bracket.firstChild)bracket.removeChild(bracket.firstChild);}
  const editor=await createScoreEditor(importScoreDocument(xml.toString()));
  const groups=markedTuplets(indexMusicXml(parseMusicXml(editor.snapshot().xml)).notes.values());
  assert.deepEqual([outer,inner].map(id=>{const v=groups.get(id)!.view;return [v.actual,v.normal,v.unit?.value,v.canReshape];}),[[5,4,'eighth',true],[3,2,'16th',true]]);
  await editor.apply([{type:'edit-tuplet',tupletId:outer,change:{kind:'dissolve'}}],0);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.slice(0,3).map(n=>n.duration),['1/6','1/6','1/6']);
});

const twoStaff = (notes:string) => importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure><attributes><divisions>3</divisions><staves>2</staves></attributes>'+notes+'</measure></part></score-partwise>');
function tripletNote(id:string,staff:number,step?:string,bracket?:string,chord=false) {
  return `<note id="${id}">${chord?'<chord/>':''}${step?`<pitch><step>${step}</step><octave>4</octave></pitch>`:'<rest/>'}<duration>1</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification><staff>${staff}</staff>${bracket?`<notations><tuplet type="${bracket}"${bracket==='start'?' id="cross"':''}/></notations>`:''}</note>`;
}

test('reshape keeps true cross-staff bracket members and writes one carrier per slot',async()=>{
  const editor=await createScoreEditor(twoStaff(tripletNote('a',1,'C','start')+tripletNote('b',2,'D')+tripletNote('c',1,'E','stop')));
  await editor.apply([{type:'edit-tuplet',tupletId:'cross',change:{kind:'ratio',actual:4,normal:2}}],0);
  const index=indexMusicXml(parseMusicXml(editor.snapshot().xml)), group=markedTuplets(index.notes.values()).get('cross')!;
  assert.deepEqual(group.notes.slice(0,3).map(n=>[n.view.id,n.view.staff,n.view.at]),[['a',1,'0'],['b',2,'1/4'],['c',1,'1/2']]);
  assert.deepEqual([...index.notes.values()].filter(n=>['0','1/4','1/2','3/4'].includes(n.view.at)).map(n=>n.view.id).sort(),group.view.noteIds.slice().sort());
});

test('inferred parallel triplets copy only their staff-owned structural rests and chord heads',async()=>{
  const editor=await createScoreEditor(twoStaff(tripletNote('a',1,'C')+tripletNote('chord',1,'E',undefined,true)+tripletNote('r',1)+tripletNote('s',1)+'<backup><duration>3</duration></backup>'+tripletNote('u',2)+tripletNote('v',2)+tripletNote('w',2)));
  const {parseScoreClipboard}=await import('../../src/score/clipboard-validation.js');
  const single=parseScoreClipboard(editor.prepareClipboard(['a'],'a',0).text);
  assert.equal(single.events.length,1);assert.equal(single.events[0]?.tuplet?.complete,false);
  const chord=parseScoreClipboard(editor.prepareClipboard(['a','chord'],'a',0).text);
  assert.deepEqual(chord.lanes.map(l=>l.staff),[1]);assert.equal(chord.events.length,4);
});

test('an inner edit retains a tied outside attack and updates one Clip source release',async()=>{
  const seed=await createScoreEditor(blank());
  await seed.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0);
  const inner=(await seed.apply([{type:'create-tuplet',position:{...position,offset:'2/5'},actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  const ids:string[]=[];
  for(const [offset,value] of [['0','eighth'],['2/5','16th']] as const)ids.push((await seed.apply([{type:'insert-event',position:{...position,offset},duration:{value,dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],seed.snapshot().revision)).selection[0]!);
  const {appendElement,child}=await import('../../src/score/xml.js'),xml=parseMusicXml(seed.snapshot().xml);
  for(const [i,id] of ids.entries()){const n=xml.getElementById(id)!,type=i?'stop':'start';appendElement(n,'tie').setAttribute('type',type);appendElement(child(n,'notations')??appendElement(n,'notations'),'tied').setAttribute('type',type);}
  const {importClipScore}=await import('../../src/score/clip-source.js'),{clipEndpointResiduals}=await import('../../src/score/clip-validation.js'),{clipGroup}=await import('./support/performance.js');
  const score=importScoreDocument(xml.toString()),{group:backing}=await importClipScore([{pitch:62,startTime:.01,duration:.54,velocity:91,releaseVelocity:43}],{title:'Tie'});
  const local=ids.map(noteId=>({noteId,sourceId:backing.sources[0]!.id}));
  backing.endpointResiduals=clipEndpointResiduals(backing.sources,backing.sourceOrigin,local,indexMusicXml(parseMusicXml(score.xml)));
  const bindings=local.map(({noteId,sourceId})=>({noteId,source:{groupId:backing.id,sourceId}}));
  for(const [change,tail,release] of [[{kind:'ratio',actual:5,normal:2},'2/25',.49666666666666665],[{kind:'dissolve'},'1/5',.6166666666666667]] as const){
    const editor=await createScoreEditor({...score,groups:[backing],defaults:[{partId:'P',groupId:backing.id}],bindings});
    const result=await editor.apply([{type:'edit-tuplet',tupletId:inner,change}],0),index=indexMusicXml(parseMusicXml(result.document.xml));
    assert.deepEqual(ids.map(id=>{const n=index.notes.get(id)!;return [n.view.at,n.view.duration,child(n.element,'tie')?.getAttribute('type')];}),[['0','2/5','start'],['2/5',tail,'stop']]);
    const after=clipGroup(result.document);assert.equal(after.sources.length,1);assert.deepEqual(after.endpointResiduals,backing.endpointResiduals);
    assert.equal(after.sources[0]?.startTime,.01);assert.ok(Math.abs(after.sources[0]!.duration+.01-release)<1e-9);
    assert.deepEqual(clipGroup(await editor.undo(1)).sources,backing.sources);
  }
});

test('reducing an expanded outer group rolls back when the retired tail contains an inner bracket',async()=>{
  const editor=await createScoreEditor(blank());
  const outer=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  const inner=(await editor.apply([{type:'create-tuplet',position:{...position,offset:'8/5'},actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  await editor.apply([{type:'insert-event',insertion:{scope:'voice'},position,duration:eighth,content:{kind:'rest'}}],2);
  const before=editor.snapshot();
  await assert.rejects(editor.apply([{type:'edit-tuplet',tupletId:outer,change:{kind:'ratio',actual:4,normal:3}}],before.revision),/inside its existing tuplet/);
  assert.deepEqual(editor.snapshot(),before);
  const groups=markedTuplets(indexMusicXml(parseMusicXml(before.xml)).notes.values());
  assert.equal(groups.get(inner)?.view.parentId,outer);
});

async function emptyNestedGroups(){
  const editor=await createScoreEditor(blank());
  const outer=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).tupletSelection!;
  const inner=(await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  return {editor,outer,inner};
}

test('partial tie across nested ratios pastes only into the compatible written destination',async()=>{
  const {editor:seed}=await emptyNestedGroups(),ids:string[]=[];
  const {appendElement,child}=await import('../../src/score/xml.js');
  for(const [offset,value,step] of [['4/15','16th','D'],['2/5','eighth','D'],['6/5','eighth','E']] as const){
    ids.push((await seed.apply([{type:'insert-event',position:{...position,offset},duration:{value,dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step,octave:4}}]}}],seed.snapshot().revision)).selection[0]!);
  }
  const xml=parseMusicXml(seed.snapshot().xml);
  for(const [i,id] of ids.slice(0,2).entries()){
    const n=xml.getElementById(id)!,type=i?'stop':'start';
    appendElement(n,'tie').setAttribute('type',type);
    appendElement(child(n,'notations')??appendElement(n,'notations'),'tied').setAttribute('type',type);
  }
  const source=await createScoreEditor(importScoreDocument(xml.toString()));
  const text=source.prepareClipboard([ids[0]!],ids[0]!,0).text;
  const target=await emptyNestedGroups(),at={...position,offset:'4/15'},before=target.editor.snapshot();
  const {decodeScoreClipboard,encodeScoreClipboard}=await import('../../src/score/clipboard-codec.js');
  const forged=decodeScoreClipboard(text).value as import('../../src/score/clipboard-fragment.js').ScoreClipboardFragment;
  assert.equal(forged.events.length,1);
  assert.equal(forged.events[0]!.tuplet!.complete,false);
  const tail=forged.events[0]!.segments[1]!;
  tail.xml=tail.xml.replace('<actual-notes>5','<actual-notes>10');
  await assert.rejects(target.editor.pasteClipboard(encodeScoreClipboard(forged).text,at,undefined,2),/fragment is invalid/);
  assert.deepEqual(target.editor.snapshot(),before);
  await assert.rejects(target.editor.pasteClipboard(text,{...at,offset:'4/5'},undefined,2),/compatible destination/);
  assert.deepEqual(target.editor.snapshot(),before);
  const splitStaff=parseMusicXml(before.xml),destinationIndex=indexMusicXml(splitStaff);
  const attrs=splitStaff.getElementsByTagName('attributes')[0]!;
  (child(attrs,'staves')??appendElement(attrs,'staves')).textContent='2';
  const lowerContinuation=[...destinationIndex.notes.values()].find(n=>n.view.at==='2/5')!;
  (child(lowerContinuation.element,'staff')??appendElement(lowerContinuation.element,'staff')).textContent='2';
  const splitTarget=await createScoreEditor(importScoreDocument(splitStaff.toString()));
  const splitBefore=splitTarget.snapshot();
  await assert.rejects(splitTarget.pasteClipboard(text,at,undefined,splitBefore.revision),/compatible destination tuplet/);
  assert.deepEqual(splitTarget.snapshot(),splitBefore);
  const result=await target.editor.pasteClipboard(text,at,undefined,2);
  const canonical=indexMusicXml(parseMusicXml(result.document.xml)),groups=markedTuplets(canonical.notes.values());
  assert.deepEqual([...groups.keys()].sort(),[target.outer,target.inner].sort());
  assert.deepEqual([...canonical.notes.values()].filter(n=>n.view.kind==='pitched').map(n=>[n.view.at,n.view.duration,child(n.element,'tie')?.getAttribute('type')]),
    [['4/15','2/15','start'],['2/5','2/5','stop']]);
  assert.equal(groups.get(target.inner)?.view.parentId,target.outer);
  assert.ok([...groups.values()].every(g=>g.view.canReshape));
  assert.equal((await target.editor.undo(3)).xml,before.xml);
});

test('time insertion preserves implicit local bracket counts through export, reshape and dissolve',async()=>{
  const {editor:seed,outer,inner}=await emptyNestedGroups(),xml=parseMusicXml(seed.snapshot().xml);
  const {exportScoreOwnerXml}=await import('../../src/score/project.js');
  for(const id of [outer,inner]){
    const mark=xml.getElementById(id)!;
    while(mark.firstChild)mark.removeChild(mark.firstChild);
    mark.setAttribute('placement','above');
    mark.setAttribute('color','#336699');
  }
  const editor=await createScoreEditor(importScoreDocument(xml.toString()));
  const inserted=await editor.apply([{type:'insert-event',position,insertion:{scope:'voice'},duration:{value:'16th',dots:0},content:{kind:'rest'}}],0);
  const exported=importScoreDocument(exportScoreOwnerXml(inserted.document));
  for(const snapshot of [inserted.document,exported]){
    const index=indexMusicXml(parseMusicXml(snapshot.xml)),groups=markedTuplets(index.notes.values());
    assert.deepEqual([outer,inner].map(id=>{const g=groups.get(id)!;return [g.view.actual,g.view.normal,g.view.unit?.value,g.view.canReshape,g.start.getAttribute('placement'),g.start.getAttribute('color')];}),
      [[5,4,'eighth',true,'above','#336699'],[3,2,'16th',true,'above','#336699']]);
  }
  for(const id of [outer,inner]){
    const reopened=await createScoreEditor(exported);
    const ratio=await reopened.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'ratio',actual:id===inner?5:6,normal:id===inner?2:4}}],reopened.snapshot().revision);
    const roundtrip=await createScoreEditor(importScoreDocument(exportScoreOwnerXml(ratio.document)));
    const dissolved=await roundtrip.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'dissolve'}}],roundtrip.snapshot().revision);
    const final=markedTuplets(indexMusicXml(parseMusicXml(exportScoreOwnerXml(dissolved.document))).notes.values());
    assert.deepEqual([...final.keys()],[id===outer?inner:outer]);
  }
});
