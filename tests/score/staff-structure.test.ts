import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { createScoreDocument, importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { indexScoreView } from '../../src/score/index.js';
import { markedTuplets } from '../../src/score/rhythm-tuplets.js';
import { readScoreStaffStructure } from '../../src/score/staff-structure-context.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { exportScoreOwnerXml, projectFromLeaf } from '../../src/score/project.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';

const score = (...bars: string[]) => importScoreDocument('<score-partwise xmlns:v="urn:vendor"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">' +
  bars.map((b,i) => '<measure number="'+(i+1)+'">'+b+'</measure>').join('') + '</part></score-partwise>');
const add = (referenceStaff: number, side: 'above'|'below') => ({type:'add-staff' as const,partId:'P1',referenceStaff,side});
const del = (staff: number) => ({type:'delete-staff' as const,partId:'P1',staff});
const attrs = (body: string) => '<attributes>'+body+'</attributes>';
const count = (n: number) => attrs('<staves>'+n+'</staves>');
const backup = (n: number) => '<backup><duration>'+n+'</duration></backup>';
const note = (id: string, staff?: number, dur=1, step='C', chord=false) => '<note id="'+id+'">'+(chord?'<chord/>':'')+'<pitch><step>'+step+'</step><octave>4</octave></pitch><duration>'+dur+'</duration><voice>1</voice>'+(staff?'<staff>'+staff+'</staff>':'')+'</note>';
const meter = (beats: number,num='') => '<time'+(num?' number="'+num+'"':'')+'><beats>'+beats+'</beats><beat-type>4</beat-type></time>';
const guitar = readFileSync(new URL('./fixtures/alternate-guitar.musicxml',import.meta.url),'utf8').replaceAll('id="P"','id="P1"');
const pitched = (xml: string) => indexScoreView({xml}).view.notes.filter(n => n.kind !== 'rest').map(n => [n.id,n.at,n.duration,n.voice,n.staff,n.midiPitch]);
const events = (bytes: Uint8Array) => {
  const mid = parseMidi(bytes);
  return mid.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap<(number|string)[]>(event => {
      tick += event.deltaTime;
      return event.type === 'noteOn' || event.type === 'noteOff' ? [[event.type,event.noteNumber,tick/mid.header.ticksPerBeat!,event.velocity,event.channel]] : [];
    });
  });
};

test('insert above an implicit first staff and delete a middle staff in a single reversible batch', async () => {
  const original = score(attrs('<divisions>2</divisions>'+meter(4)+'<staves>2</staves><clef id="treble"><sign>G</sign><line>2</line></clef><v:clef number="1"/>') +
    '<print><staff-layout id="space"><staff-distance>80</staff-distance></staff-layout><measure-numbering id="numbers">system</measure-numbering></print>' +
    note('c',undefined,2)+backup(2)+'<bookmark id="anchor" element="pitch"/>'+note('g',2,2,'G')+'<barline location="right"/>');
  const editor = await createScoreEditor(original);
  assert.deepEqual(parseScoreEdits([add(1,'above'),del(2)]),[add(1,'above'),del(2)]);
  const inserted = await editor.apply([add(1,'above')],0);
  assert.equal(inserted.selection,undefined);
  assert.deepEqual(inserted.staffChanges,[{type:'add',partId:'P1',staff:1}]);
  assert.deepEqual(pitched(inserted.document.xml),[['c','0','1','1',2,60],['g','0','1','1',3,67]]);
  const xml = parseMusicXml(inserted.document.xml), index = indexScoreView(inserted.document);
  assert.deepEqual(index.view.notes.filter(n=>n.kind==='rest').map(n=>[n.at,n.duration,n.staff,n.voice]),[['0','1',1,'2']]);
  assert.equal(xml.getElementById('treble')!.getAttribute('number'),'2');
  assert.equal(xml.getElementsByTagNameNS('urn:vendor','clef')[0]!.getAttribute('number'),'1');
  assert.equal(xml.getElementById('space')!.getAttribute('number'),'2');
  assert.equal(xml.getElementById('numbers')!.getAttribute('staff'),'2');
  assert.equal(bookmarkTarget(xml.getElementById('anchor')!)?.parentElement?.getAttribute('id'),'g');
  assert.equal(index.measures[0]!.entries.find(e=>e.node.localName==='barline')!.before.toFraction(),'1');
  assert.deepEqual(events(await exportScoreMidi(inserted.document)),events(await exportScoreMidi(original)));
  const reopened = importScoreFile(compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(inserted.document))),'piano.mxl');
  assert.deepEqual(pitched(reopened.xml),pitched(inserted.document.xml));
  const edited = await editor.apply([del(2),add(2,'below')],1);
  assert.deepEqual(edited.staffChanges,[{type:'delete',partId:'P1',staff:2},{type:'add',partId:'P1',staff:3}]);
  assert.deepEqual(pitched(edited.document.xml),[['g','0','1','1',2,67]]);
  assert.equal((await editor.undo(2)).xml,inserted.document.xml);
  assert.equal((await editor.redo(3)).xml,edited.document.xml);
});

for (const [target, removal, survives] of [
  ['its staff', del(1), false],
  ['the other staff', del(2), true],
  ['its part', {type:'delete-part',partId:'P1'}, false],
] as const) {
  test('tuplet selection after a batch creates a group and deletes ' + target, async () => {
    const editor = await createScoreEditor(createScoreDocument({
      title:'Duo', parts:[{id:'P1',name:'Piano',presetId:'treble-staff'},{id:'P2',name:'Flute',presetId:'treble-staff'}],
      measures:1, meter:{beats:4,beatType:4},
    }));
    await editor.apply([add(1,'below')],0);
    const result = await editor.apply([
      {type:'create-tuplet',position:{partId:'P1',measureIndex:0,offset:'0',voice:'1',staff:1},actual:3,normal:2,unit:{value:'eighth',dots:0}},
      removal,
    ],1);
    const groups = markedTuplets(indexScoreView(result.document).notes.values());
    if (survives) {
      const id = result.tupletSelection;
      assert.ok(id && groups.has(id));
      const edited = await editor.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'bracket',visible:false}}],2);
      assert.equal(parseMusicXml(edited.document.xml).getElementById(id)?.getAttribute('bracket'),'no');
    } else {
      assert.equal(groups.size,0);
      assert.equal('tupletSelection' in result,false);
    }
  });
}

test('opening same-beat settings, dynamic staff availability and exact bar durations use the written stream', async () => {
  const first = count(1)+note('one',1)+backup(1)+count(3)+attrs('<clef number="3"><sign>percussion</sign></clef>')+note('drum',3);
  const original = score(first,count(2)+note('two',2,1)+attrs('<divisions>3</divisions>')+note('triplet',1,1),attrs('<time><senza-misura/></time>'));
  const editor = await createScoreEditor(original);
  const structure = readScoreStaffStructure(indexScoreView(original),'P1');
  assert.deepEqual(structure,{partId:'P1',openingStaffCount:3,minimumStaffCount:2,staves:[{staff:1,noteCount:2},{staff:2,noteCount:1},{staff:3,noteCount:1}]});
  await assert.rejects(editor.apply([add(3,'below')],0),/P1.*measure 2.*beat 0/);
  await assert.rejects(editor.apply([del(3)],0),/P1.*measure 2.*beat 0/);
  const adjusted = (await editor.apply([add(3,'above')],0)).document, edited = indexScoreView(adjusted);
  assert.deepEqual(edited.view.notes.filter(n=>n.kind==='rest').map(n=>[n.measureIndex,n.duration]),[[0,'1'],[1,'4/3']]);
  assert.deepEqual(edited.measures.map(m=>m.span.toFraction()),['1','4/3','0']);
  assert.equal(childText(edited.measures[0]!.contexts.at(-1)!.clefs.get(3)!,'sign'),'percussion');
  assert.deepEqual(pitched(adjusted.xml).map(n=>n.slice(0,4)),pitched(original.xml).map(n=>n.slice(0,4)));
});

test('alternate retains its predecessor and TAB setup is copied onto an independent regular staff', async () => {
  const original = importScoreDocument(guitar.replace('</staff-tuning>','</staff-tuning><capo>2</capo>')), editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([add(2,'above')],0),/alternate/);
  await assert.rejects(editor.apply([del(1)],0),/alternate/);
  assert.equal(editor.canUndo,false);
  const adjusted = (await editor.apply([add(2,'below')],0)).document;
  const context = indexScoreView(adjusted).measures[0]!.contexts.at(-1)!;
  assert.deepEqual(context.staffSetups.get(3)?.pitches,context.staffSetups.get(2)?.pitches);
  assert.equal(context.staffSetups.get(3)?.capo,2);
  assert.deepEqual([context.staffSetups.get(3)?.role,childText(context.clefs.get(3)!,'sign')],['regular','TAB']);
  const overridden = await editor.apply([{...add(3,'below'),clef:{clef:'bass',octaveChange:-1}}],1);
  const clef = indexScoreView(overridden.document).measures[0]!.contexts.at(-1)!.clefs.get(4)!;
  assert.deepEqual([childText(clef,'sign'),childText(clef,'clef-octave-change')],['F','-1']);
});

test('removing a cross-staff chord leader retains an intervening direction and all remaining attacks', async () => {
  const direction = '<direction id="tempo"><direction-type><words id="deleted">dolce</words></direction-type><staff>2</staff><sound tempo="72"/></direction>';
  const original = score(count(3)+note('head',2,2)+direction+note('short',1,1,'D',true)+note('next',3,1,'G')+
    '<forward id="advance"><duration>1</duration><voice>1</voice><staff>2</staff></forward>'+note('last',1));
  const editor = await createScoreEditor(original), changed = (await editor.apply([del(2)],0)).document, idx = indexScoreView(changed);
  assert.deepEqual(pitched(changed.xml),[['short','0','1','1',1,62],['next','2','1','1',2,67],['last','4','1','1',1,60]]);
  assert.equal(idx.notes.get('short')!.view.chord,false);
  assert.equal(idx.measures[0]!.entries.find(e=>(e.node as import('@xmldom/xmldom').Element).getAttribute?.('id')==='tempo')!.before.toFraction(),'2');
  const xml = parseMusicXml(changed.xml);
  assert.equal(xml.getElementById('deleted'),null);
  assert.equal(child(xml.getElementById('tempo')!,'sound')!.getAttribute('tempo'),'72');
  assert.equal(childText(xml.getElementById('advance')!,'staff'),undefined);
  assert.equal(childText(xml.getElementById('advance')!,'voice'),undefined);
  const mid = parseMidi(await exportScoreMidi(changed));
  assert(mid.tracks.flat().some(e=>e.type==='setTempo' && e.microsecondsPerBeat===833333));
});

test('a surviving explicit XML reference and removing the only staff reject atomically', async () => {
  for (const [original,pattern] of [
    [score(count(2)+note('old',1)+note('new',2)+'<v:target v:ref="old"/>'),/reference.*old/],
    [score(note('solo',1)),/Delete part/],
  ] as const) {
    const editor = await createScoreEditor(original);
    await assert.rejects(editor.apply([del(1)],0),pattern);
    assert.deepEqual(editor.snapshot(),original);
    assert.equal(editor.canUndo,false);
  }
});

test('removing a clock-bearing first staff keeps the lower meter and the original changes through empty bars',async()=>{
  const original=score(attrs(meter(3,'1')+'<staves>2</staves>')+note('old',1,3)+backup(3)+attrs(meter(5,'2'))+note('new',2,3),
    attrs(meter(2,'1')),'',note('last',2,2));
  const editor=await createScoreEditor(original),after=(await editor.apply([del(1)],0)).document;
  const view=indexScoreView(after).view;
  assert.deepEqual(view.parts,indexScoreView(original).view.parts);
  assert.deepEqual(view.declarations.flatMap(d=>d.kind==='time-signature'?[[d.staff,d.value?.groups]]:[]),[[1,[{beats:5,beatType:4}]]]);
  assert.deepEqual(view.notes.map(n=>[n.id,n.at,n.staff]),[['new','0',1],['last','7',1]]);
  assert.deepEqual((await editor.undo(1)).xml,original.xml);
});

test('adding a top staff inherits the initial signature and leaves later local changes on the original staff',async()=>{
  const original=score(attrs(meter(4)+'<staves>2</staves>')+note('a',1,4),'',note('b',1,4));
  const editor=await createScoreEditor(original);
  const local={type:'set-time-signature' as const,partId:'P1',scope:'staff' as const,staff:1,measureIndex:0,offset:'0',groups:[{beats:5,beatType:8}]};
  const edited=await editor.apply([local,{...local,measureIndex:1,groups:[{beats:7,beatType:8}]}],0);
  const added=await editor.apply([add(1,'above')],1), view=indexScoreView(added.document).view;
  const times=view.declarations.filter(d=>d.kind==='time-signature');
  assert.deepEqual(times.filter(d=>d.measureIndex===0).map(d=>[d.staff,d.value?.groups[0]?.beats]),[[null,4],[2,5],[1,5]]);
  assert.deepEqual(times.filter(d=>d.measureIndex===1).map(d=>[d.id,d.staff]),[[edited.declarationSelection,2]]);
  assert.deepEqual(view.parts,indexScoreView(original).view.parts);
});

test('adding a staff retains the clock order of opening declarations in rewound voices',async()=>{
  const original=score(count(2)+note('a',1,4)+backup(4)+attrs(meter(3,'1')+
    meter(4,'1').replace('<time ','<time id="second" '))+note('b',2,4),'',note('c',2,4));
  const editor=await createScoreEditor(original);
  await editor.apply([{type:'delete-declaration',declarationId:'second'}],0);
  const added=await editor.apply([add(1,'above')],1);
  assert.deepEqual(indexScoreView(added.document).view.parts,indexScoreView(original).view.parts);
  assert.deepEqual(events(await exportScoreMidi(added.document)),events(await exportScoreMidi(original)));
});

test('Clip and MIDI groups keep the exact surviving events, routes, source IDs and capture residuals',async () => {
  const track: MidiEvent[] = [{type:'noteOn',channel:3,deltaTime:1,noteNumber:60,velocity:91},
    {type:'noteOn',channel:3,deltaTime:1,noteNumber:67,velocity:72},{type:'noteOff',channel:3,deltaTime:99,noteNumber:60,velocity:37},
    {type:'noteOff',channel:3,deltaTime:1,noteNumber:67,velocity:42},{type:'endOfTrack',deltaTime:0}];
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:100},tracks:[track]}));
  const clip = await importClipScore([{pitch:60,startTime:0.01,duration:1,velocity:91,releaseVelocity:37},{pitch:67,startTime:0.02,duration:1,velocity:72,releaseVelocity:42}],{title:'Piano',grid:'1/16',sourceEndBeat:2});
  const midi = await importMidiScore(bytes,{title:'Piano',grid:'1/16'});
  for (const raw of [clip.document,midi.document]) {
    const original = snapshotScoreDocument({...raw,xml:score(count(2)+note('c',1)+backup(1)+note('g',2,1,'G')).xml,
      bindings:raw.bindings.map((b,i)=>({...b,noteId:i===0?'c':'g'}))});
    const before = events(await exportScoreMidi(original)), editor = await createScoreEditor(original);
    const inserted = (await editor.apply([add(1,'above')],0)).document;
    assert.deepEqual(inserted.bindings,original.bindings);
    assert.deepEqual(events(await exportScoreMidi(inserted)),before);
    const changed = (await editor.apply([del(3)],1)).document;
    assert.deepEqual(changed.bindings,original.bindings.filter(b=>b.noteId==='c'));
    assert.deepEqual(events(await exportScoreMidi(changed)),before.filter(e=>e[1]===60));
    if (raw.groups[0]!.kind==='clip') assert.deepEqual(await projectLinkedClip(changed,raw.groups[0]!.id,'P1'),[raw.groups[0]!.sources[0]]);
  }
});

test('the project edit requires a native source and keeps other occurrences and sources bound',async () => {
  const original = score(count(2)+note('top',1)+note('bottom',2));
  const project = projectFromLeaf(original,{originals:{current:'piano'}}), sourceId = project.sources[0]!.id;
  project.sources.push({...project.sources[0]!,id:'other'});
  project.occurrences.push({...project.occurrences[0]!,id:'repeat',at:'2'}, {id:'other-visit',sourceId:'other',at:'4'});
  const editor = await createScoreOwnerEditor(project);
  await assert.rejects(editor.apply([del(2)],0),/source/);
  const edited = (await editor.apply([del(2)],0,{sourceId})).document;
  assert(edited.version===3);
  assert.deepEqual(edited.occurrences,project.occurrences);
  assert.equal(edited.sources.find(s=>s.id==='other')!.document.xml,original.xml);
  assert.deepEqual(pitched(edited.sources.find(s=>s.id===sourceId)!.document.xml).map(n=>n[0]),['top']);
});


test('a shared capture retains the actual attack, release and Clip row, and a removed middle segment rolls back',async () => {
  const raw = (await importClipScore([{pitch:60,startTime:0.01,duration:3,velocity:87,releaseVelocity:43,probability:0.7}],{title:'Take',grid:'1/16',sourceEndBeat:4})).document;
  const bind = raw.bindings[0]!.source;
  const tied = (id:string,staff:number,edges:string[],extra='') => note(id,staff).replace('<voice>',edges.map(type=>'<tie type="'+type+'"/>').join('')+'<voice>').replace('</note>',extra+'</note>');
  const xml = score(count(3) + tied('a',2,['start'],'<lyric><text>attack lyric</text></lyric>')+tied('b',1,['stop','start'])+
    tied('c',3,['stop']).replace('id="c"','id="c" end-dynamics="30"')).xml;
  const initial = snapshotScoreDocument({...raw,xml,bindings:['a','b','c'].map(noteId=>({noteId,source:bind}))});
  const editor = await createScoreEditor(initial), clip = initial.groups[0]!.id;
  const performed = events(await exportScoreMidi(initial));
  const linked = await projectLinkedClip(initial,clip,'P1');
  await assert.rejects(editor.apply([del(1)],0),/Source .*P1.*staff 1.*measure 1.*middle segment/);
  assert.deepEqual(editor.snapshot(),initial);
  const head = (await editor.apply([del(2)],0)).document;
  assert.deepEqual(head.bindings.map(b=>b.noteId),['b','c']);
  assert.deepEqual(events(await exportScoreMidi(head)),performed);
  assert.deepEqual(await projectLinkedClip(head,clip,'P1'),linked);
  assert.equal(parseMusicXml(head.xml).getElementsByTagName('lyric').length,0);
  const tail = (await editor.apply([del(2)],1)).document;
  assert.deepEqual(tail.bindings,[{noteId:'b',source:bind}]);
  assert.deepEqual(events(await exportScoreMidi(tail)),performed);
  assert.deepEqual(await projectLinkedClip(tail,clip,'P1'),linked);
});

test('cross-staff ties, slurs and beams retain only their surviving connected boundaries',async () => {
  const beamed = (id:string,staff:number,beam:string,slur:string,tie:string) => note(id,staff)
    .replace('<voice>',tie?'<tie type="'+tie+'"/><voice>':'<voice>')
    .replace('</note>','<beam number="1">'+beam+'</beam><notations>'+(slur?'<slur type="'+slur+'" number="3"/>':'')+'</notations></note>');
  const original = score(attrs('<divisions>2</divisions><staves>3</staves>')+
    beamed('a',1,'begin','start','start')+beamed('b',2,'continue','continue','stop')+beamed('c',3,'end','stop',''));
  const editor = await createScoreEditor(original), changed = (await editor.apply([del(2)],0)).document;
  const xml = parseMusicXml(changed.xml);
  assert.equal(xml.getElementsByTagName('tie').length,0);
  assert.equal(xml.getElementsByTagName('beam').length,0);
  assert.deepEqual(indexScoreView(changed).annotations.annotations.filter(a=>a.view.kind==='slur').map(a=>a.view.kind==='slur' && [a.view.start,a.view.end]),[[{noteId:'a'},{noteId:'c'}]]);
  assert.deepEqual(events(await exportScoreMidi(changed)).map(x=>x.slice(0,3)),[['noteOn',60,0],['noteOff',60,0.5],['noteOn',60,1],['noteOff',60,1.5]]);
});

test('a removed make-time grace is rejected only when it changes the surviving common clock',async () => {
  const grace=(id:string,staff:number) => note(id,staff).replace('<pitch>','<grace make-time="1"/><pitch>').replace('<duration>1</duration>','');
  const original = score(count(2)+grace('ornament',2)+note('keep',1)+note('remove',2));
  const editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([del(2)],0),/grace timing/);
  assert.deepEqual(editor.snapshot(),original);
});

test('inserted staff inherits its opening key and transposition, retaining layout scope, range and linked declaration targets',async () => {
  const setup = '<staves>3</staves><part-symbol top-staff="1" bottom-staff="2">brace</part-symbol>'+
    '<key number="2"><fifths>3</fifths></key><transpose number="2"><chromatic>2</chromatic></transpose>'+
    '<clef number="2" id="bass"><sign id="sign">F</sign><line>4</line><v:data v:ref="sign"/></clef>'+
    '<v:transpose number="2"><v:instrument>vendor</v:instrument></v:transpose>';
  const xml = score(attrs(setup)+note('f',2,1,'F').replace('<voice>1</voice>','')+attrs('<transpose number="2"><chromatic>4</chromatic></transpose>')+note('g',2,1,'G')).xml
    .replace('<part-list>','<defaults><staff-layout number="2"><staff-distance>69</staff-distance></staff-layout></defaults><part-list>');
  const original=importScoreDocument(xml), editor=await createScoreEditor(original), changed=(await editor.apply([add(2,'above')],0)).document;
  const after = parseMusicXml(changed.xml), contexts = indexScoreView(changed).measures[0]!.contexts;
  const cloned = Array.from(after.getElementsByTagName('clef')).find(e=>e.getAttribute('number')==='2')!;
  const link = cloned.getElementsByTagNameNS('urn:vendor','data')[0]!.getAttributeNS('urn:vendor','ref')!;
  assert.equal(after.getElementById(link),child(cloned,'sign'));
  assert.equal(after.getElementById('sign')!.parentElement,after.getElementById('bass'));
  assert.equal(after.getElementById('bass')!.getAttribute('number'),'3');
  assert.equal(childText(contexts.at(-1)!.keys.get(2)!,'fifths'),'3');
  assert.deepEqual([contexts.at(-1)!.transpositions.get(2)?.chromatic,contexts.at(-1)!.transpositions.get(3)?.chromatic],[2,4]);
  assert.equal(after.getElementsByTagName('part-symbol')[0]!.getAttribute('bottom-staff'),'3');
  assert.equal(child(after.getElementsByTagName('defaults')[0]!,'staff-layout')!.getAttribute('number'),'2');
  assert.equal(child(after.getElementsByTagName('print')[0]!,'staff-layout')!.getAttribute('number'),'3');
  assert.equal(after.getElementsByTagNameNS('urn:vendor','transpose')[0]!.getAttribute('number'),'2');
  assert.deepEqual(pitched(changed.xml).map(n=>n[5]),pitched(original.xml).map(n=>n[5]));
  assert.equal(indexScoreView(changed).view.notes.find(n=>n.kind==='rest')!.voice,'2');
});

const staffRole = (staff:number, role:string) => '<staff-details number="'+staff+'"><staff-type>'+role+'</staff-type></staff-details>';
async function tempoAndPedals(doc: ReturnType<typeof score>) {
  const midi = parseMidi(await exportScoreMidi(doc));
  return midi.tracks.flatMap(track => {
    let tick=0;
    return track.flatMap<(number|string)[]>(event => {
      tick+=event.deltaTime;
      if (event.type==='controller') return [[tick/midi.header.ticksPerBeat!,event.controllerType,event.value]];
      return event.type==='setTempo' ? [[tick/midi.header.ticksPerBeat!,'tempo',event.microsecondsPerBeat]] : [];
    });
  });
}

test('deleting the first staff preserves an explicit senza-misura transition and the next attack',async () => {
  const original=score(attrs('<staves>2</staves>'+meter(3,'1'))+note('one',2,3),attrs('<time number="1" id="free"><senza-misura/></time>'),note('next',2));
  const after=(await (await createScoreEditor(original)).apply([del(1)],0)).document;
  assert.deepEqual(indexScoreView(after).measures.map(m=>m.span.toFraction()),['3','0','1']);
  assert.equal(indexScoreView(after).notes.get('next')!.view.at,'3');
  assert(parseMusicXml(after.xml).getElementById('free'));
});

test('removing a staff with a pedal and offset sound keeps the original sounding control points',async () => {
  const marker='<direction id="marks"><direction-type><pedal type="start"/></direction-type><staff>2</staff><sound tempo="90" damper-pedal="yes"><offset>1</offset></sound></direction>';
  const open=attrs('<staves>2</staves>'+staffRole(2,'regular'));
  for(const role of ['regular','alternate']) {
    const original=score(open+marker+note('a',1),attrs(staffRole(2,role))+note('b',1));
    const expected=await tempoAndPedals(original);
    assert(expected.some(e=>e[0]===1&&e[1]==='tempo'&&e[2]===666667));
    assert.equal(expected.some(e=>e[1]===64),role==='regular');
    const after=(await (await createScoreEditor(original)).apply([del(2)],0)).document;
    assert.deepEqual(await tempoAndPedals(after),expected);
  }
});

test('a silent system pedal uses a surviving alternate staff or reports the conflicting mark',async () => {
  const pedal='<direction id="systemPedal" system="only-top"><direction-type><pedal id="pedal" type="start"/></direction-type><staff>2</staff></direction>';
  const plain=score(attrs('<staves>2</staves>'+staffRole(2,'alternate'))+pedal+note('a',1));
  const editor=await createScoreEditor(plain);
  await assert.rejects(editor.apply([del(2)],0),/P1.*measure 1.*pedal/i);
  assert.deepEqual(editor.snapshot(),plain);
  const alternate=score(attrs('<staves>4</staves>'+staffRole(2,'alternate')+staffRole(4,'alternate'))+pedal+note('a',1));
  const after=(await (await createScoreEditor(alternate)).apply([del(2)],0)).document;
  assert.deepEqual(await tempoAndPedals(after),await tempoAndPedals(alternate));
  assert.equal(childText(parseMusicXml(after.xml).getElementById('systemPedal')!,'staff'),'3');
});

test('unscoped harmony retains both pitch views at the harmony offset through a top-staff edit',async () => {
  const trans='<transpose number="1"><diatonic>1</diatonic><chromatic>2</chromatic></transpose>';
  const harmony='<harmony id="symbol"><root><root-step>C</root-step></root><kind>major</kind><offset>1</offset></harmony>';
  const original=score(count(2)+note('one',1),harmony+note('before',1)+attrs(trans)+note('two',2));
  const {projectPitchXml}=await import('../../src/score/layout-pitch.js');
  const read=(source:string)=>['written','concert'].map(view=>parseMusicXml(projectPitchXml(source,view as 'written'|'concert')).getElementById('symbol')!.getElementsByTagName('root-step')[0]!.textContent);
  assert.deepEqual(read(original.xml),['C','D']);
  const editor=await createScoreEditor(original);
  const changed=await editor.apply([add(1,'above')],0);
  assert.deepEqual(read(changed.document.xml),['C','D']);
  assert.equal(child(parseMusicXml(changed.document.xml).getElementById('symbol')!,'staff'),undefined);
  const before=await editor.undo(1);
  await assert.rejects(editor.apply([del(1)],2),/P1.*measure 2.*harmony/i);
  assert.deepEqual(editor.snapshot(),before);
  const explicit=importScoreDocument(original.xml.replace('</harmony>','<staff>2</staff></harmony>'));
  const local=(await (await createScoreEditor(explicit)).apply([del(1)],0)).document;
  assert.deepEqual(read(local.xml),read(explicit.xml));
});

test('different staff transpositions constrain only unscoped harmonies whose actual pitch would change',async () => {
  const trans=(n:number,diatonic:number,chromatic:number)=>'<transpose number="'+n+'"><diatonic>'+diatonic+'</diatonic><chromatic>'+chromatic+'</chromatic></transpose>';
  for(const [amount,harmony] of [
    [trans(1,1,2),''],
    [trans(1,1,2),'<harmony><root><root-step>C</root-step></root><kind>none</kind></harmony>'],
    [trans(1,7,12),'<harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>'],
    [trans(1,1,2)+trans(2,1,2),'<harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>'],
  ]) {
    const original=score(attrs('<staves>2</staves>'+amount)+harmony+note('survives',2));
    const next=(await (await createScoreEditor(original)).apply([del(1)],0)).document;
    assert.deepEqual(pitched(next.xml).map(n=>n[5]),pitched(original.xml).map(n=>n[5]));
    const {projectPitchXml}=await import('../../src/score/layout-pitch.js');
    for (const view of ['written','concert'] as const) {
      const root=(xml:string)=>parseMusicXml(projectPitchXml(xml,view)).getElementsByTagName('root-step')[0]?.textContent;
      assert.equal(root(next.xml),root(original.xml));
    }
  }
});

test('a system pedal keeps the tempo and damper when its offset sound technique falls on an alternate staff',async () => {
  const mark='<direction system="only-top"><direction-type><pedal type="start"/></direction-type><staff>2</staff><sound tempo="90" pizzicato="yes"><offset>1</offset></sound></direction>';
  const original=score(count(2)+mark+note('a',1),attrs(staffRole(2,'alternate'))+note('b',1));
  const expected=await tempoAndPedals(original);
  assert(expected.some(e=>e[0]===0 && e[1]===64 && e[2]===127));
  assert(expected.some(e=>e[0]===1 && e[1]==='tempo' && e[2]===666667));
  const edited=(await (await createScoreEditor(original)).apply([del(2)],0)).document;
  assert.deepEqual(await tempoAndPedals(edited),expected);
});

test('top staff restores its own pitch after the declaration used by an unscoped harmony expires',async () => {
  const trans=(chromatic:number)=>attrs('<transpose number="1"><chromatic>'+chromatic+'</chromatic></transpose>');
  const harmony=(id:string,kind:string)=>'<harmony id="'+id+'"><root><root-step>C</root-step></root><kind>'+kind+'</kind></harmony>';
  for (const initial of [0,1]) {
    const original=score(count(2)+(initial ? trans(initial) : '')+note('one',1),trans(2)+harmony('chord','major')+note('two',1),
      trans(4)+harmony('empty','none')+note('three',1),trans(0)+harmony('unison','major')+note('four',1));
    const editor=await createScoreEditor(original);
    const added=(await editor.apply([add(1,'above')],0)).document;
    const {projectPitchXml}=await import('../../src/score/layout-pitch.js');
    const roots=(xml:string)=>['chord','empty','unison'].map(id=>parseMusicXml(projectPitchXml(xml,'concert')).getElementById(id)!.getElementsByTagName('root-step')[0]!.textContent);
    assert.deepEqual(roots(added.xml),roots(original.xml));
    const inserted=(await editor.apply([{type:'insert-event',placement:'overwrite',position:{partId:'P1',measureIndex:2,staff:1,voice:'2',offset:'0'},
      duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1)).document;
    const native=indexScoreView(inserted);
    assert.equal(native.notes.get('three')?.view.midiPitch,64);
    assert.deepEqual(native.view.notes.filter(n=>n.measureIndex===2&&n.staff===1&&n.kind==='pitched').map(n=>n.midiPitch),[60+initial]);
  }
});

const chromaticDeclaration = (semitones: number, staff?: number) =>
  '<transpose' + (staff === undefined ? '' : ' number="' + staff + '"') + '><chromatic>' + semitones + '</chromatic></transpose>';
const sharedSeventh = chromaticDeclaration(7), scopedThird = chromaticDeclaration(4, 1);
for (const [layout, boundary] of [
  ['common alone', attrs(sharedSeventh)],
  ['separate blocks', attrs(scopedThird) + attrs(sharedSeventh)],
  ['single block', attrs(scopedThird + sharedSeventh)],
] as const) test('a later common transposition controls both C4 attacks after a staff edit: ' + layout, async () => {
  const harmony = (kind: string) => '<harmony><root><root-step>C</root-step></root><kind>' + kind + '</kind></harmony>';
  const original = score(attrs('<staves>2</staves>' + chromaticDeclaration(1,1)) + note('first',1),
    attrs(chromaticDeclaration(2,1)) + harmony('major') + note('second',1), boundary + harmony('none') + note('third',1));
  const editor = await createScoreEditor(original);
  await editor.apply([add(1,'above')],0);
  const entered = await editor.apply([{type:'insert-event',placement:'overwrite',
    position:{partId:'P1',measureIndex:2,staff:1,voice:'2',offset:'0'},duration:{value:'quarter',dots:0},
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1);
  const notes = indexScoreView(entered.document).view.notes.filter(n=>n.measureIndex===2 && n.kind==='pitched');
  assert.deepEqual(notes.map(n=>[n.staff,n.midiPitch]).sort((a,b)=>a[0]!-b[0]!),[[1,67],[2,67]]);
});
