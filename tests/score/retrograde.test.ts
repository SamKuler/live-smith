import { beamGroups } from '../../src/score/rhythm-beams.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { performanceNotes } from '../../src/score/midi-performance.js';
import { writeMidi } from 'midi-file';
import { clipGroup, midiGroup } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { indexMusicXml } from '../../src/score/index.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { tiedNotes } from '../../src/score/ties.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';
import type { ScoreDocument } from '../../src/score/types.js';

const reverse = (noteIds: string[]) => ({ type: 'retrograde-events' as const, noteIds });
const note = (id: string, step: string, length: number, extra = '', prefix = '', staff = 1) =>
  `<note id="${id}">${prefix}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${length}</duration><voice>a</voice><staff>${staff}</staff>${extra}</note>`;
const forward = (ticks: number) => `<forward><duration>${ticks}</duration></forward>`;
const make = (body: string) => importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions><time><beats>7</beats><beat-type>8</beat-type></time><staves>2</staves></attributes>' + body + '</measure></part></score-partwise>');
function musicalNotes(doc: ScoreDocument) {
  const index = indexMusicXml(parseMusicXml(doc.xml));
  return Object.fromEntries([...index.notes.values()].filter(n => n.view.kind === 'pitched' && !n.view.grace).flatMap(n => {
    const chain = tiedNotes(n, index.notes.values()).sort((a,b) => new Fraction(a.view.at).compare(b.view.at));
    return chain[0] === n ? [[n.view.id, [n.view.at, chain.reduce((sum, m) => sum.add(m.view.duration), new Fraction(0)).toFraction(), n.view.pitch, n.view.staff, n.view.voice]]] : [];
  }));
}
test('a sparse 7/8 passage reflects complete cross-staff chords on one exact axis and preserves an independent lyric and middle note', async () => {
  const score = make(forward(2) + note('a','C',2,'<lyric><text>ta</text></lyric>') + note('e','E',2,'','<chord/>',2) + forward(2) + note('fixed','F',1) + forward(2) + note('b','D',3));
  const editor = await createScoreEditor(score), old = musicalNotes(score);
  const command = reverse(['b','e']);
  assert.deepEqual(parseScoreEdits([command]),[command]);
  assert.throws(() => parseScoreEdits([{ ...command, target: {} }]));
  const once = await editor.apply([command],0);
  const now = musicalNotes(once.document);
  assert.deepEqual(Object.fromEntries(Object.entries(now).map(([id, v]) => [id, v[0]])), { a:'5/2',e:'5/2',fixed:'3/2',b:'1/2' });
  assert.equal(child(parseMusicXml(once.document.xml).getElementById('a')!,'lyric')!.textContent,'ta');
  const second = await editor.apply([reverse(once.selection)],1);
  assert.deepEqual(musicalNotes(second.document),old);
  assert.deepEqual((await editor.undo(2)).xml,once.document.xml);
  assert.deepEqual((await editor.undo(3)).xml,score.xml);
  assert.deepEqual((await editor.redo(4)).xml,once.document.xml);
});
test('adjacent notes exchange atomically, an unchanged single event creates no history, and a real destination intersection rejects', async () => {
  const simple = make(note('a','C',2) + note('b','D',4));
  const editor = await createScoreEditor(simple);
  const same = await editor.apply([reverse(['a'])],0);
  assert.deepEqual(same.document,simple); assert.equal(editor.canUndo,false);
  const swapped = await editor.apply([reverse(['a','b'])],0);
  assert.deepEqual([musicalNotes(swapped.document).a![0],musicalNotes(swapped.document).b![0]],['1','0']);
  const blocked = make(note('a','C',2) + note('fixed','F',1) + forward(2) + note('b','D',4));
  const other = await createScoreEditor(blocked);
  await assert.rejects(other.apply([reverse(['a','b'])],0),/another event/);
  assert.deepEqual(other.snapshot(),blocked); assert.equal(other.canUndo,false);
});
test('nested tuplets keep both authored bracket identities, ratios and reversed note membership through both operations', async () => {
  const editor = await createScoreEditor(createScoreDocument({ title:'Nested', parts:[{id:'P',name:'P',presetId: 'treble-staff'}], measures:2, meter:{beats:4,beatType:4} }));
  const position = {partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
  const outer = (await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:{value:'eighth',dots:0}}],0)).tupletSelection!;
  const inner = (await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:{value:'16th',dots:0}}],1)).tupletSelection!;
  const inserted = await editor.apply([{type:'insert-event',position,duration:{value:'16th',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],2);
  const groups = (doc:ScoreDocument) => markedTuplets(indexMusicXml(parseMusicXml(doc.xml)).notes.values());
  const once = await editor.apply([reverse(inserted.selection)],3);
  const twice = await editor.apply([reverse(once.selection)],4);
  for (const id of [outer,inner]) {
    const old = groups(inserted.document).get(id)!.view, reflected = groups(once.document).get(id)!.view;
    assert.deepEqual(reflected.noteIds,[...old.noteIds].reverse());
    assert.deepEqual([reflected.actual,reflected.normal,reflected.parentId,reflected.unit],[old.actual,old.normal,old.parentId,old.unit]);
    assert.deepEqual(groups(twice.document).get(id)!.view.noteIds,old.noteIds);
  }
});

test('written attack and release roles survive a barline; an unresolved tie or inverted slur leaves history untouched', async () => {
  const head = note('head','E',2,'<notations><tied type="start"/></notations>').replace('<voice>', '<tie type="start"/><voice>');
  const tail = note('tail','E',2,'<notations><tied type="stop"/></notations><lyric number="2"><text>held</text></lyric>').replace('<voice>','<tie type="stop"/><voice>');
  const score = make(note('a','C',2) + forward(10) + head + '</measure><measure number="2">' + tail + forward(12));
  const editor = await createScoreEditor(score);
  const result = await editor.apply([reverse(['tail','a'])],0);
  assert.deepEqual([musicalNotes(result.document).head![0],musicalNotes(result.document).head![1],musicalNotes(result.document).a![0]],['0','1','7/2']);
  assert.equal(child(parseMusicXml(result.document.xml).getElementById('tail')!,'lyric')!.textContent,'held');
  assert.deepEqual(musicalNotes((await editor.apply([reverse(result.selection)],1)).document), musicalNotes(score));
  for (const body of [
    note('a','C',2,'<notations><slur type="start" number="1"/></notations>') + note('b','D',2,'<notations><slur type="stop" number="1"/></notations>'),
    note('a','C',2,'<notations><tied type="stop"/></notations>').replace('<voice>','<tie type="stop"/><voice>') + note('b','D',2),
    note('a','C',4) + note('e','E',2,'','<chord/>') + note('b','D',2),
  ]) {
    const leaf = make(body), other = await createScoreEditor(leaf);
    await assert.rejects(other.apply([reverse(['a','b'])],0), /endpoint|continuous|attack times/);
    assert.deepEqual(other.snapshot(),leaf); assert.equal(other.canUndo,false);
  }
});
test('a single full project appearance resolves real source IDs; repeated appearances update together only through the source view', async () => {
  const leaf = make(note('a','C',2) + note('b','D',4));
  const project = projectFromLeaf(leaf);
  const full = await createScoreOwnerEditor(project);
  const ids = inspectScoreDocument(full.documentView()).notes.filter(n => n.kind === 'pitched').map(n => n.id);
  const changed = await full.apply([reverse(ids)],0);
  assert.equal(changed.document.version,3);
  if (changed.document.version === 3) assert.equal(musicalNotes(changed.document.sources[0]!.document).a![0],'1');
  const occurrence = project.occurrences[0]!;
  project.occurrences.push({...occurrence,id:'again',at:'4'});
  const editor = await createScoreOwnerEditor(project);
  const visible = inspectScoreDocument(editor.documentView()).notes.filter(n => n.kind === 'pitched');
  await assert.rejects(editor.apply([reverse(visible.slice(0,2).map(n => n.id))],0), /source/i);
  assert.deepEqual(editor.snapshot(),project);
  await editor.apply([reverse(['a','b'])],0,{sourceId:occurrence.sourceId});
  assert.deepEqual(inspectScoreDocument(editor.documentView()).notes.filter(n => n.pitch?.step === 'C').map(n => n.at),['1','5']);
  assert.deepEqual(await editor.undo(1),{...project,revision:2});
});
test('negative-origin Clip notes keep their endpoint residuals, individual expressions and source identities', async () => {
  const notes = [{pitch:60,startTime:-0.23,duration:0.24,velocity:89,releaseVelocity:32,velocityDeviation:5,probability:0.75,muted:true,selected:true},
    {pitch:64,startTime:0.53,duration:0.24,velocity:79,releaseVelocity:28}];
  const doc = (await importClipScore(notes,{title:'Clip',grid:'1/16',sourceEndBeat:4})).document;
  const before = clipGroup(doc), editor = await createScoreEditor(doc);
  const ids = before.sources.map(n => doc.bindings.find(b => b.source.sourceId === n.id)!.noteId);
  const first = await editor.apply([reverse(ids)],0), after = clipGroup(first.document);
  assert.deepEqual(after.sources,before.sources.map((n,i) => ({...n,startTime:i ? -0.22 : 0.52})));
  assert.deepEqual([after.sourceOrigin,after.endpointResiduals],[before.sourceOrigin,before.endpointResiduals]);
  assert.deepEqual(clipGroup((await editor.apply([reverse(first.selection)],1)).document).sources,before.sources);
});
test('MIDI note endpoints move by the written displacement while CC, track events and encoding retain their identities', async () => {
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:3,channel:4,noteNumber:60,velocity:92},{type:'noteOff',deltaTime:116,channel:4,noteNumber:60,velocity:29},
    {type:'controller',deltaTime:10,channel:4,controllerType:11,value:78},{type:'noteOn',deltaTime:353,channel:4,noteNumber:67,velocity:73},
    {type:'noteOff',deltaTime:121,channel:4,noteNumber:67,velocity:0,byte9:true},{type:'endOfTrack',deltaTime:1200},
  ]]}));
  const leaf = (await importMidiScore(bytes,{title:'Residuals',grid:'1/16'})).document, editor = await createScoreEditor(leaf);
  const noteIds = inspectScoreDocument(leaf).notes.filter(n => n.kind === 'pitched').map(n => n.id);
  const before = midiGroup(leaf), first = await editor.apply([reverse(noteIds)],0), after = midiGroup(first.document);
  const oldNotes = performanceNotes(before.performance), now = performanceNotes(after.performance);
  assert.deepEqual(now.map(n=>[n.pitch,n.startTick,n.endTick]).sort(),[[60,483,599],[67,2,123]]);
  const events = new Set(oldNotes.flatMap(n=>[n.onEventId,n.offEventId]));
  assert.deepEqual(after.performance.tracks.flatMap(t=>t.events.filter(e=>!events.has(e.id))),before.performance.tracks.flatMap(t=>t.events.filter(e=>!events.has(e.id))));
  assert.deepEqual(now.map(n=>[n.id,n.pitch,n.velocity,n.releaseVelocity,n.channel]).sort(),oldNotes.map(n=>[n.id,n.pitch,n.velocity,n.releaseVelocity,n.channel]).sort());
  assert.deepEqual(midiGroup((await editor.apply([reverse(first.selection)],1)).document).performance,before.performance);
});


test('a double-dotted note keeps its written value and both dots; the fixed direction retains its authored beat', async () => {
  const dotted = note('long','E',7).replace('<staff>','<type>quarter</type><dot/><dot/><staff>');
  const fixed = '<direction id="fixed"><direction-type><words>calm</words></direction-type></direction>';
  const leaf = make(dotted+fixed+note('short','C',2));
  const editor = await createScoreEditor(leaf), first = await editor.apply([reverse(['short','long'])],0);
  const element = parseMusicXml(first.document.xml).getElementById('long')!;
  assert.equal(child(element,'type')!.textContent,'quarter'); assert.equal(element.getElementsByTagName('dot').length,2);
  const words = (doc: ScoreDocument) => inspectScoreDocument(doc).annotations.find(a=>a.kind==='words')!;
  assert.deepEqual(words(first.document).position,words(leaf).position);
  assert.deepEqual(musicalNotes((await editor.apply([reverse(first.selection)],1)).document),musicalNotes(leaf));
});
test('selected lyrics on a rest keep their owner, and a barline that would divide their rest rejects without changing the score', async () => {
  const rest = '<note id="pause"><rest/><duration>4</duration><voice>a</voice><type>quarter</type><lyric><text>breath</text></lyric></note>';
  const score = make(rest+note('a','A',2));
  const editor = await createScoreEditor(score), once = await editor.apply([reverse(['pause','a'])],0);
  const changed = indexMusicXml(parseMusicXml(once.document.xml)).notes.get('pause')!;
  assert.equal(changed.view.at,'1/2'); assert.equal(child(changed.element,'lyric')!.textContent,'breath');
  const clipped = make(rest+forward(10)+'</measure><measure number="2">'+forward(1)+note('a','A',1));
  const other = await createScoreEditor(clipped);
  await assert.rejects(other.apply([reverse(['pause','a'])],0),/marked rest/); assert.deepEqual(other.snapshot(),clipped);
});
test('a complete explicit beam reverses its endpoints but an unselected member keeps its authored connection', async () => {
  const eighth = (id:string, step:string, mark:string) => note(id,step,2,mark ? '<beam number="1">'+mark+'</beam>' : '').replace('<staff>', '<type>eighth</type><staff>');
  const leaf = make(eighth('a','C','begin')+eighth('b','D','end')+eighth('c','E',''));
  const editor = await createScoreEditor(leaf);
  await assert.rejects(editor.apply([reverse(['a','c'])],0),/complete beam/); assert.deepEqual(editor.snapshot(),leaf);
  const after = await editor.apply([reverse(['a','b','c'])],0), xml = parseMusicXml(after.document.xml);
  assert.equal(child(xml.getElementById('b')!,'beam')!.textContent,'begin');
  assert.equal(child(xml.getElementById('a')!,'beam')!.textContent,'end');
});
test('the written reflection keeps pickup length and reports an actual change of repeat visits at a fixed barline', async () => {
  const opening = note('a','C',2), last = note('b','D',2);
  const score = (repeat: string) => importScoreDocument(make(opening+repeat+'</measure><measure number="2">'+last+forward(12)).xml.replace('<measure number="1">','<measure number="1" implicit="yes">'));
  const pickup = score(''), editor = await createScoreEditor(pickup);
  const first = await editor.apply([reverse(['a','b'])],0);
  assert.deepEqual([musicalNotes(first.document).a![0],musicalNotes(first.document).b![0]],['1/2','0']);
  const repeated = score('<barline location="right"><repeat direction="backward"/></barline>'), other = await createScoreEditor(repeated);
  await assert.rejects(other.apply([reverse(['a','b'])],0),/playback visit/);
  assert.deepEqual(other.snapshot(),repeated);
});


test('an addressed tuplet follows a cross-bar reversal with its original display and foreign XML', async () => {
  const triple = (id:string, marks:string) => '<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>a</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>'+marks+'</note>';
  const opening = '<notations><tuplet type="start" id="trip" number="2" bracket="no"><tuplet-actual><tuplet-number>3</tuplet-number><tuplet-type>eighth</tuplet-type></tuplet-actual><tuplet-normal><tuplet-number>2</tuplet-number><tuplet-type>eighth</tuplet-type></tuplet-normal><x:style xmlns:x="urn:tuplet">violet</x:style></tuplet></notations>';
  const end = '<notations><tuplet type="stop" id="finish" number="2"/></notations>';
  const leaf = make('<attributes><divisions>6</divisions></attributes><link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#trip"/>'+forward(19)+triple('a',opening)+'</measure><measure number="2">'+triple('b','')+triple('c',end)+forward(17));
  const editor = await createScoreEditor(leaf), swap = await editor.apply([reverse(['b'])],0);
  const xml = parseMusicXml(swap.document.xml), group = markedTuplets(indexMusicXml(xml).notes.values()).get('trip')!;
  assert.deepEqual(group.view.noteIds,['c','b','a']); assert.equal(group.view.bracket,false);
  assert.equal(group.stop!.getAttribute('id'),'finish');
  assert.equal(group.start.getElementsByTagNameNS('urn:tuplet','style')[0]!.textContent,'violet');
  assert.equal(xml.getElementsByTagName('link')[0]!.getAttributeNS('http://www.w3.org/1999/xlink','href'),'#trip');
});


test('a tuplet beginning with a different written value keeps its original implicit ratio unit', async () => {
  const event = (id:string, ticks:number, type:string, mark:string) => '<note id="'+id+'"><pitch><step>C</step><octave>4</octave></pitch><duration>'+ticks+'</duration><voice>a</voice><type>'+type+'</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><notations>'+mark+'</notations></note>';
  const leaf = make('<attributes><divisions>6</divisions></attributes>'+event('short',2,'eighth','<tuplet id="group" type="start"/>')+event('long',4,'quarter','<tuplet type="stop"/>'));
  const editor = await createScoreEditor(leaf), once = await editor.apply([reverse(['short'])],0);
  const group = (doc: ScoreDocument) => markedTuplets(indexMusicXml(parseMusicXml(doc.xml)).notes.values()).get('group')!.view;
  assert.deepEqual(group(once.document).unit,group(leaf).unit);
  assert.deepEqual(group(once.document).noteIds,['long','short']);
  assert.deepEqual(musicalNotes((await editor.apply([reverse(once.selection)],1)).document),musicalNotes(leaf));
  const unmarked = importScoreDocument(leaf.xml.replace(/<tuplet [^>]*\/>/gu,''));
  const hidden = await createScoreEditor(unmarked), reversed = await hidden.apply([reverse(['short'])],0);
  assert.deepEqual(musicalNotes((await hidden.apply([reverse(reversed.selection)],1)).document),musicalNotes(unmarked));

});


test('two parts and two voices use the same axis while an unselected lower staff and voice stay fixed', async () => {
  const source = make(note('a','C',2) + forward(2) + note('b','D',2) + forward(8)).xml;
  const added = '<part id="Q"><measure number="1"><attributes><divisions>4</divisions><time><beats>7</beats><beat-type>8</beat-type></time><staves>2</staves></attributes>'+forward(9)+note('late','G',3)+'<backup><duration>12</duration></backup>'+forward(3)+note('voice','B',1).replace('<voice>a','<voice>other')+'<backup><duration>4</duration></backup>'+note('fixed','F',2,'','',2)+'</measure></part>';
  const leaf = importScoreDocument(source.replace('</part-list>','<score-part id="Q"><part-name>Other</part-name></score-part></part-list>').replace('</score-partwise>',added+'</score-partwise>'));
  const editor = await createScoreEditor(leaf), first = await editor.apply([reverse(['late','voice','b','a'])],0);
  const at = musicalNotes(first.document);
  assert.deepEqual([at.a![0],at.b![0],at.late![0],at.voice![0],at.fixed![0]], ['5/2','3/2','0','2','0']);
  assert.deepEqual(musicalNotes((await editor.apply([reverse(first.selection)],1)).document),musicalNotes(leaf));
});


test('partial declarations of either tuplet side keep independent local values when the first carrier becomes a nested subdivision', async () => {
  const setup = await createScoreEditor(createScoreDocument({title:'Nested',parts:[{id:'P',name:'P',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}}));
  const position = {partId:'P',staff:1,voice:'1',measureIndex:0,offset:'0'};
  const outer = (await setup.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:{value:'eighth',dots:0}}],0)).tupletSelection!;
  const inner = await setup.apply([{type:'create-tuplet',position:{...position,offset:'8/5'},actual:3,normal:2,unit:{value:'16th',dots:0}}],1);
  const groups = (doc:ScoreDocument) => markedTuplets(indexMusicXml(parseMusicXml(doc.xml)).notes.values());
  for (const side of ['actual','normal'] as const) {
    const xml = parseMusicXml(inner.document.xml), start = xml.getElementById(outer)!;
    const innerStart = xml.getElementById(inner.tupletSelection!)!;
    for (const declared of childElements(innerStart)) innerStart.removeChild(declared);
    const explicit = child(start,'tuplet-'+side)!;
    child(explicit,'tuplet-number')!.setAttribute('id','printed-count');
    child(explicit,'tuplet-type')!.setAttribute('color','#885522');
    const declared = explicit.toString();
    start.removeChild(child(start, side === 'actual' ? 'tuplet-normal' : 'tuplet-actual')!);
    const leaf = importScoreDocument(xml.toString()), old = groups(leaf);
    const editor = await createScoreEditor(leaf), first = await editor.apply([reverse(old.get(outer)!.view.noteIds)],0);
    const twice = await editor.apply([reverse(first.selection)],1);
    for (const doc of [first.document,twice.document]) {
      const read = groups(doc);
      for (const [id, before] of old) {
        const group = read.get(id)!;
        assert.deepEqual([group.view.actual,group.view.normal,group.view.unit,group.localRatio?.toFraction(),group.effectiveRatio?.toFraction(),group.view.canReshape],
          [before.view.actual,before.view.normal,before.view.unit,before.localRatio?.toFraction(),before.effectiveRatio?.toFraction(),true]);
      }
      assert.equal(child(read.get(outer)!.start,'tuplet-'+side)!.toString(),declared);
      assert.equal(childElements(read.get(inner.tupletSelection!)!.start).length,0);
    }
  }
});
test('an explicit beam keeps its pitched and rest members, levels, and authored mark identities in reversed order', async () => {
  const cell = (id:string, step:string, role:string) => '<note id="'+id+'">'+(step ? '<pitch><step>'+step+'</step><octave>4</octave></pitch>' : '<rest/>')+
    '<duration>1</duration><voice>a</voice><type>16th</type>'+[1,2].map(level=>'<beam id="'+id+'-beam-'+level+'" number="'+level+'" color="#773311">'+role+'</beam>').join('')+'</note>';
  const leaf = make(cell('a','C','begin')+cell('b','','continue')+cell('c','E','end')), editor = await createScoreEditor(leaf);
  const read = (doc:ScoreDocument) => beamGroups([...indexMusicXml(parseMusicXml(doc.xml)).notes.values()]).map(group => [group.number, group.members.map(n => {
    const mark=childElements(n.element,'beam').find(m=>Number(m.getAttribute('number'))===group.number)!;
    return [n.view.id,mark.getAttribute('id'),mark.getAttribute('color')];
  })]);
  await assert.rejects(editor.apply([reverse(['b','c'])],0),/complete beam/);
  assert.deepEqual(editor.snapshot(),leaf); assert.equal(editor.canUndo,false);
  const first = await editor.apply([reverse(['a','b','c'])],0);
  assert.deepEqual(read(first.document),[1,2].map(level=>[level,['c','b','a'].map(id=>[id,id+'-beam-'+level,'#773311'])]));
  assert.deepEqual(read((await editor.apply([reverse(first.selection)],1)).document),read(leaf));
});
test('a divided rest protects addressed and editorial XML at its original onset and permits ordinary silence to split', async () => {
  const body = (content:string,link='') => make(link+'<note id="pause"><rest/><duration>4</duration><voice>a</voice><type>quarter</type>'+content+'</note>'+forward(10)+'</measure><measure number="2">'+forward(1)+note('late','A',1));
  const ref = (id:string) => '<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#'+id+'"/>';
  for (const [content,address] of [
    ['<notations id="layer" print-object="no"><?editor breath?></notations>',ref('layer')],
    ['<notations><?editor breath?></notations>',''], ['<notations print-object="no"/>',''], ['',ref('pause')]
  ]) {
    const leaf=body(content!,address), editor=await createScoreEditor(leaf);
    await assert.rejects(editor.apply([reverse(['pause','late'])],0),/marked rest/);
    assert.deepEqual(editor.snapshot(),leaf); assert.equal(editor.canUndo,false);
  }
  const leaf=body('<notations/>'), editor=await createScoreEditor(leaf), first=await editor.apply([reverse(['pause','late'])],0);
  const index=indexMusicXml(parseMusicXml(first.document.xml));
  const pieces=first.selection.map(id=>index.notes.get(id)!.view).filter(n=>n.kind==='rest');
  assert.equal(pieces.length,2); assert.equal(new Set(pieces.map(n=>n.measureIndex)).size,2);
  assert.deepEqual(musicalNotes((await editor.apply([reverse(first.selection)],1)).document),musicalNotes(leaf));
});

test('a divided rest can carry an addressed editorial layer through its independently mirrored tuplet endpoint', async () => {
  const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>eighth</normal-type></time-modification>';
  const rest='<note id="pause"><rest/><duration>8</duration><voice>a</voice><type>quarter</type>'+tm+'<notations id="editorial" print-object="no"><?editor group?><tuplet type="start" id="trip"/></notations></note>';
  const end=note('trip-note','B',4,tm+'<notations><tuplet type="stop"/></notations>').replace('<staff>','<type>eighth</type><staff>');
  const body='<attributes><divisions>12</divisions></attributes><link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#editorial"/>'+rest+end+forward(30)+'</measure><measure number="2">'+forward(1)+note('late','G',3);
  const leaf=make(body), editor=await createScoreEditor(leaf), first=await editor.apply([reverse(['pause','late'])],0);
  const twice=await editor.apply([reverse(first.selection)],1);
  const at=(doc:ScoreDocument)=>{
    const index=indexMusicXml(parseMusicXml(doc.xml)), group=markedTuplets(index.notes.values()).get('trip')!;
    const layer=group.start.parentElement!;
    assert.equal(layer.getAttribute('id'),'editorial');
    assert.ok(Array.from(layer.childNodes).some(n=>n.nodeType===7 && n.nodeValue==='group'));
    return index.notes.get(layer.parentElement!.getAttribute('id')!)!.view.at;
  };
  assert.deepEqual([at(leaf),at(first.document),at(twice.document)],['0','17/6','0']);
});
