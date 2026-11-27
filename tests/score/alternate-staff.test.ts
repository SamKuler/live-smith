import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { indexScoreView } from '../../src/score/index.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { measureTimeline } from '../../src/score/measure-timeline.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreOwnerView, type ScoreOwnerDocument } from '../../src/score/project.js';
import { writtenPlaybackClock } from '../../src/score/project-written-window.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import type { ScoreDocumentV2 } from '../../src/score/types.js';
import { parseMusicXml, scoreProjectFields, serializeMusicXml } from '../../src/score/xml.js';

const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name + '.musicxml', import.meta.url), 'utf8');
const guitar = fixture('alternate-guitar');
const leaf = (xml: string) => importScoreFile(Buffer.from(xml), 'Guitar.musicxml');
const open = (xml: string) => importPortableScore(leaf(xml));
const written = (owner: ScoreOwnerDocument) => indexScoreView(scoreOwnerView(owner), true);
const score = (...bars: string[]) => '<score-partwise xmlns:v="urn:vendor"><part-list><score-part id="P1"><part-name>Guitar</part-name></score-part></part-list><part id="P1">' +
  bars.map((bar, i) => '<measure number="' + (i + 1) + '">' + bar + '</measure>').join('') + '</part></score-partwise>';
const setup = (body: string) => '<attributes>' + body + '</attributes>';
const details = (body: string, staff = '') => '<staff-details' + (staff ? ' number="' + staff + '"' : '') + '>' + body + '</staff-details>';
const role = (value: string, staff = '2') => details('<staff-type>' + value + '</staff-type>', staff);
const note = (id: string, staff: number, length = 1, extra = '', attributes = '') => '<note id="' + id + '" ' + attributes +
  '><pitch><step>E</step><octave>4</octave></pitch><duration>' + length + '</duration><voice>1</voice><staff>' + staff + '</staff>' + extra + '</note>';
const backward = (length: number) => '<backup><duration>' + length + '</duration></backup>';
const sound = (attrs: string, staff = 2, offset = 0, body = '') => '<direction><direction-type><words>Pedal</words></direction-type><staff>' + staff +
  '</staff><sound ' + attrs + '>' + body + (offset ? '<offset>' + offset + '</offset>' : '') + '</sound></direction>';
async function performed(owner: ScoreOwnerDocument) {
  return (await projectScoreNotes(owner)).notes.map(n => [n.pitch, n.start.toFraction(), n.end.toFraction(), n.velocity, n.releaseVelocity]);
}
async function events(owner: ScoreOwnerDocument, layoutId?: string) {
  const midi = parseMidi(await exportScoreMidi(owner, layoutId ? { layoutId } : {}));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.map(event => ({...event, at:(tick += event.deltaTime) / midi.header.ticksPerBeat!}));
  });
}
function detach(xml: string) {
  const doc = parseMusicXml(xml,true);
  for (const field of scoreProjectFields(doc.documentElement!)) field.parentNode!.removeChild(field);
  return leaf(serializeMusicXml(doc));
}
test('dual notation and lyrics stay editable while explicit alternate TAB contributes one fewer E4 to MIDI and Clip playback', async () => {
  const native = leaf(guitar), owner = open(guitar);
  assert.deepEqual(inspectScoreDocument(scoreOwnerView(owner)).notes.map(n => [n.id,n.staff,n.midiPitch,n.tab]), [
    ['upper',1,64,undefined], ['lower',2,64,{string:1,fret:0}],
  ]);
  assert.ok(inspectScoreDocument(native).annotations.some(a => a.kind === 'lyric' && a.noteId === 'lower'));
  const editor = await createScoreEditor(native);
  const edit = await editor.apply([{type:'set-lyric',noteId:'lower',verse:'1',text:'mi'}],0);
  assert.deepEqual(await performed(edit.document), [[64,'0','1',80,64]]);
  assert.equal((await editor.undo(1)).xml,native.xml);
  const endpoints = (await events(owner)).filter(e => e.type === 'noteOn' || e.type === 'noteOff');
  assert.deepEqual(endpoints.map(e => [e.type,e.noteNumber,e.at]), [['noteOn',64,0],['noteOff',64,1]]);
  assert.equal((await performed(open(guitar.replace('<staff-type>alternate</staff-type>','')))).length,2);
  assert.equal((await performed(open(score(setup('<clef><sign>TAB</sign><line>5</line></clef>') + note('solo',1))))).length,1);
});

test('role changes follow score time across backup, sparse tuning patches, native namespaces and explicit recovery', async () => {
  const xml = score(note('same-beat',1) + backward(1) + setup(role('alternate','')) + note('mirror',1),
    setup(details('<?live-smith-staff-tuning-reset?><v:staff-type>regular</v:staff-type><capo>2</capo>')) + note('inherits',1),
    setup(role('regular','')) + note('regular',1) + setup(details('<staff-type>alternate</staff-type><staff-type>regular</staff-type>')) + note('conflict',1),
    setup(role('alternate','')) + setup(role('future','')) + note('unknown',1));
  assert.deepEqual((await performed(open(xml))).map(n => n.slice(1,3)), [['2','3'],['3','4'],['4','5']]);
  assert.equal(written(open(xml)).notes.size,6);
});

test('alternate grace and note techniques remain visible through a window without moving ordinary attacks or the score clock', async () => {
  const grace = '<note id="borrow"><grace steal-time-following="50"/><pitch><step>D</step><octave>4</octave></pitch><voice>2</voice><staff>2</staff></note>';
  for (const g of [grace, grace.replace('steal-time-following="50"','make-time="4"')]) {
    const xml = guitar.replace('<note id="lower">', g + '<note id="lower" attack="3" release="9">').replace('</lyric>', '</lyric><play><mute>straight</mute></play>');
    const owner = projectFromLeaf(leaf(xml));
    Object.assign(owner.occurrences[0]!, {sourceStart:'0',sourceEnd:'1'});
    const standard = detach(exportScoreOwnerXml(owner));
    for (const material of [owner,standard]) {
      assert.deepEqual(await performed(material),[[64,'0','1',80,64]]);
      assert.equal(written(material).view.notes.filter(n => n.grace).length,1);
      assert.equal((await projectScoreNotes(material)).end.toFraction(),'1');
    }
  }
});

test('printed unison ties pair within the playing notes and a real missing endpoint identifies its staff and source', async () => {
  const tied = (id: string, staff: number, edge: string) => note(id,staff).replace('<voice>','<tie type="' + edge + '"/><voice>')
    .replace('</note>','<notations><tied number="1" type="' + edge + '"/></notations></note>');
  const xml = score(setup(role('alternate')) + tied('a',1,'start') + tied('b',1,'stop') + backward(2) + tied('aa',2,'start') + tied('bb',2,'stop'));
  assert.deepEqual(await performed(open(xml)),[[64,'0','2',80,64]]);
  const cross = score(tied('a',1,'start') + tied('b',2,'stop'));
  assert.deepEqual(await performed(open(cross)),[[64,'0','2',80,64]]);
  await assert.rejects(projectScoreNotes(open(cross.replace('<note id="a"',setup(role('alternate'))+'<note id="a"'))),/P1.*measure 1.*staff 1.*note a/u);
  const editor = await createScoreEditor(leaf(score(setup(role('alternate')) + note('a',2) + note('b',2))));
  const edited = await editor.apply([{type:'insert-annotation',annotation:{kind:'tie',startNoteId:'a',endNoteId:'b'}}],0);
  assert.ok(inspectScoreDocument(edited.document).annotations.some(a => a.kind === 'tie'));
  assert.deepEqual(await performed(edited.document),[]);
});

test('local controls use the role at their actual offset across bars while tempo keeps its global effect', async () => {
  const instrument = '<score-instrument id="g"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="g"><midi-program>1</midi-program></midi-instrument>';
  const program = (value:number) => '<midi-instrument id="g"><midi-program>' + value + '</midi-program></midi-instrument>';
  const xml = score(setup(role('alternate')) + sound('soft-pedal="yes" dynamics="5"',2,0,program(9)) +
    sound('damper-pedal="yes" dynamics="100"',2,1,program(12)) + note('a',1),
    setup(role('regular')) + sound('sostenuto-pedal="yes" tempo="75"',2,-1) + note('b',2)).replace('</part-name>','</part-name>'+instrument);
  const played = await events(open(xml));
  assert.deepEqual(played.filter(e => e.type==='controller').map(e=>[e.controllerType,e.at,e.value]),[[64,1,127]]);
  assert.deepEqual(played.filter(e=>e.type==='programChange').map(e=>[e.programNumber,e.at]),[[0,0],[11,1]]);
  assert.ok(played.some(e=>e.type==='setTempo' && e.at===0 && e.microsecondsPerBeat===800000));
  assert.deepEqual((await performed(open(xml))).map(n=>n[3]),[80,90]);
});

test('ranged unsupported declarations are checked at the attacks that use them', async () => {
  for (const [field,error] of [
    ['<transpose number="2"><chromatic>0</chromatic><double/></transpose>',/doubled instrument/],
    ['<measure-style number="2"><measure-repeat type="start">1</measure-repeat></measure-style>',/repeat shorthand/],
  ] as const) {
    const first = setup(role('alternate') + field) + note('main',1) + backward(1) + note('tab',2);
    assert.deepEqual(await performed(open(score(first))),[[64,'0','1',80,64]]);
    await assert.rejects(projectScoreNotes(open(score(first, setup(role('regular')) + note('next',2)))),error);
  }
});

test('Fine uses silent written notes and rests on the designated staff to determine total duration', async () => {
  const original = fixture('alternate-fine');
  for (const anchor of ['<rest/>','<pitch><step>E</step><octave>4</octave></pitch>']) for (const [marker, end] of [['3',8],['0.5',6],['yes',6]] as const) {
    const owner = open(original.replace('<rest/>',anchor).replace('fine="3"','fine="' + marker + '"'));
    const index = written(owner), projection = await projectScoreNotes(owner);
    assert.equal(writtenPlaybackClock(index,measureTimeline(index)).end.valueOf(),end);
    assert.equal(projection.end.valueOf(),end);
    assert.deepEqual(projection.notes.map(n=>[n.pitch,n.start.valueOf(),n.end.valueOf()]),[[60,0,2],[67,2,4],[60,4,6]]);
    assert.equal(Math.max(...(await events(owner)).filter(e=>e.type==='endOfTrack').map(e=>e.at)),end);
  }
});

test('archived portable generations restore the original project and upgrade its visible controls at the next export', async () => {
  for (const generation of [0,1]) {
    const original = fixture('alternate-generation-' + generation), project = open(original);
    assert.equal(project.version,3);
    if (project.version !== 3) assert.fail();
    const xml = exportScoreOwnerXml(project), doc = parseMusicXml(xml,true), field = scoreProjectFields(doc.documentElement!)[0]!;
    const payload = JSON.parse(gunzipSync(Buffer.from(field.textContent!.slice('gzip-base64:'.length),'base64')).toString());
    assert.equal(payload.projectionVersion,2);
    const reopened = open(xml);
    assert.deepEqual(reopened,project);
    assert.deepEqual(await performed(detach(xml)),await performed(project));
    assert.equal((await events(detach(xml))).filter(e=>e.type==='controller' && e.controllerType===67).length,0);
    const external = parseMusicXml(original,true);
    scoreProjectFields(external.documentElement!)[0]!.textContent = field.textContent;
    const edited = open(serializeMusicXml(external));
    assert.equal(edited.version,1);
    assert.ok((await events(edited)).some(e=>e.type==='controller' && e.controllerType===67));
    const editor = await createScoreOwnerEditor(reopened);
    const source = project.sources[0]!;
    const head = written(source.document).view.notes[0]!;
    const edit = await editor.apply([{type:'set-lyric',noteId:head.id,verse:'1',text:'mi'}],0,{sourceId:source.id});
    assert.equal(edit.document.version,3);
  }
});

test('cropping a held note keeps its original attack ownership in the project and exposes the new staff role in standalone notation', async () => {
  for (const [first,second] of [['regular','alternate'],['alternate','regular'],['regular','regular']]) {
    const xml = score(setup(role(first!)) + note('held',2,2,'','dynamics="99"') + backward(1) + setup(role(second!)) + '<forward><duration>1</duration></forward>');
    const owner = projectFromLeaf(leaf(xml));
    assert.equal((await performed(owner)).length,first==='regular'?1:0);
    Object.assign(owner.occurrences[0]!,{sourceStart:'1',sourceEnd:'2'});
    const full = exportScoreOwnerXml(owner), standard = detach(full), reopened = open(full);
    assert.equal(reopened.version,3);
    assert.equal((await performed(reopened)).length,first==='regular'?1:0);
    assert.equal((await performed(standard)).length,second==='regular'?1:0);
    const heads = [...written(standard).notes.values()];
    assert.equal(heads.length,1);
    assert.deepEqual([heads[0]!.view.staff,heads[0]!.view.duration,heads[0]!.element.getAttribute('dynamics')],[2,'1','99']);
  }
});

const capturedNotes = [
  {pitch:64, startTime:0.01, duration:1, velocity:91, releaseVelocity:37, selected:true, probability:0.7, velocityDeviation:-9.25},
  {pitch:67, startTime:0.02, duration:1, velocity:72, releaseVelocity:42, selected:false, probability:0.4, velocityDeviation:4.5},
];
function bindTake(take: ScoreDocumentV2) {
  const xml = guitar.replaceAll('id="P"','id="P1"').replace('id="lower"><pitch><step>E', 'id="lower"><pitch><step>G')
    .replace('<fret>0','<fret>3').replace('<sound tempo="90"/>','<sound soft-pedal="yes"/>');
  const result = snapshotScoreDocument({...take,xml:leaf(xml).xml,bindings:take.bindings.map((b,i) => ({...b,noteId:i===0?'upper':'lower'}))});
  assert.ok(result.version===2);
  return result;
}
test('precise Clip bindings retain performance fields and original identity when the linked target mutes the alternate note', async () => {
  const {document} = await importClipScore(capturedNotes,{title:'Take',grid:'1/16',sourceEndBeat:2});
  const take = bindTake(scorePerformanceView(document)), group = take.groups[0]!;
  assert.ok(group.kind==='clip');
  const original = structuredClone(group.sources);
  const linked = await projectLinkedClip(take,group.id,'P1');
  assert.deepEqual(linked,[original[0],{...original[1],muted:true}]);
  assert.deepEqual(group.sources,original);
  assert.deepEqual(await performed(take),[[64,'1/100','101/100',91,37]]);
  group.routing='part';
  assert.deepEqual((await events(take)).filter(e=>e.type==='noteOn'||e.type==='noteOff').map(e=>[e.noteNumber,e.at,e.velocity]),[[64,0.01,91],[64,1.01,37]]);
  assert.deepEqual(open(exportScoreOwnerXml(take)),take);
  group.sources[0]!.muted=true;
  assert.deepEqual((await projectLinkedClip(take,group.id,'P1')).map(n=>n.muted),[true,true]);
  assert.deepEqual(await performed(take),[]);
});

test('raw SMF separates complete source note pairs before selecting a staff and keeps independent control, device and lyric events', async () => {
  const source:MidiEvent[] = [
    {type:'programChange',deltaTime:0,channel:3,programNumber:12},
    {type:'controller',deltaTime:0,channel:3,controllerType:64,value:100},
    {type:'sysEx',deltaTime:0,data:[0x7d,1,0xf7]}, {type:'lyrics',deltaTime:0,text:'original'},
    {type:'noteOn',deltaTime:1,channel:3,noteNumber:64,velocity:91}, {type:'noteOn',deltaTime:1,channel:3,noteNumber:67,velocity:72},
    {type:'noteOff',deltaTime:99,channel:3,noteNumber:64,velocity:37}, {type:'noteOff',deltaTime:1,channel:3,noteNumber:67,velocity:42},
    {type:'endOfTrack',deltaTime:0},
  ];
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:100},tracks:[source]}));
  const take = bindTake(scorePerformanceView((await importMidiScore(bytes,{title:'Take',grid:'1/16'})).document));
  const group=take.groups[0]!; assert.ok(group.kind==='midi');
  take.layouts=[{id:'guitar',name:'Guitar',partIds:['P1']}];
  for (const layout of [undefined,'guitar']) {
    const emitted=await events(take,layout);
    assert.deepEqual(emitted.filter(e=>e.type==='noteOn'||e.type==='noteOff').map(e=>[e.noteNumber,e.at,e.velocity,e.channel]),[[64,0.01,91,3],[64,1.01,37,3]]);
    assert.deepEqual(emitted.filter(e=>e.type==='controller').map(e=>[e.channel,e.controllerType,e.value]),[[3,64,100]]);
    assert.ok(emitted.some(e=>e.type==='programChange' && e.programNumber===12 && e.channel===3));
    assert.ok(emitted.some(e=>e.type==='sysEx' && Array.from(e.data).join(',')==='125,1,247'));
    assert.ok(emitted.some(e=>e.type==='lyrics' && e.text==='original'));
  }
  const original = structuredClone(group.performance);
  take.xml = take.xml.replace('<staff-type>alternate','<staff-type>regular');
  assert.equal((await performed(take)).length,2);
  take.xml = take.xml.replace('<staff-type>regular','<staff-type>alternate');
  const routedEvents = source.filter(e=>e.type==='noteOn'||e.type==='noteOff'||e.type==='endOfTrack');
  const routedBytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:100},tracks:[routedEvents]}));
  const routed=bindTake(scorePerformanceView((await importMidiScore(routedBytes,{title:'Part',grid:'1/16'})).document));
  routed.groups[0]!.routing='part';
  assert.deepEqual(await performed(routed),[[64,'1/100','101/100',91,37]]);
  assert.deepEqual((await events(routed)).filter(e=>e.type==='noteOn'||e.type==='noteOff').map(e=>[e.noteNumber,e.at]),[[64,0.01],[64,1.01]]);
  assert.deepEqual(group.performance,original);
});

test('mixed roles in one exact bound sustain remain editable and identify the source segment when played', async () => {
  const clip = await importClipScore([{pitch:64,startTime:0,duration:5,velocity:86}],{title:'Five beats',grid:'1/16'});
  const take=scorePerformanceView(clip.document);
  const [a,b]=take.bindings;
  assert.ok(a && b && a.source.sourceId===b.source.sourceId);
  const document=parseMusicXml(take.xml), tail=document.getElementById(b.noteId)!;
  tail.parentNode!.insertBefore(document.importNode(parseMusicXml(score(setup(role('alternate',''))),true).getElementsByTagName('attributes')[0]!,true),tail);
  take.xml=serializeMusicXml(document);
  const opened=open(exportScoreOwnerXml(take));
  assert.equal(opened.version,2);
  const editor=await createScoreEditor(take);
  const edit=await editor.apply([{type:'set-lyric',noteId:b.noteId,verse:'1',text:'hold'}],0);
  const reason=new RegExp('P1.*measure 2.*staff 1.*' + b.noteId + '.*' + b.source.sourceId);
  await assert.rejects(projectScoreNotes(edit.document),reason);
  await assert.rejects(projectLinkedClip(edit.document,b.source.groupId,'P1'),reason);
  assert.deepEqual(scorePerformanceView(await editor.undo(1)).bindings,take.bindings);

  const project = projectFromLeaf(take,{originals:{current:'recording'}});
  project.timing = {tempo:[{id:'opening',at:'0',bpm:96}]};
  const source = project.sources[0]!;
  const projectEditor = await createScoreOwnerEditor(project);
  assert.deepEqual(projectEditor.documentView().diagnostics,scoreOwnerView(project).diagnostics);
  assert.equal(written(project).notes.size,2);
  const changed = await projectEditor.apply([{type:'set-lyric',noteId:b.noteId,verse:'1',text:'hold'}],0,{sourceId:source.id});
  const reopened = open(exportScoreOwnerXml(changed.document));
  assert.ok(reopened.version===3 && changed.document.version===3);
  assert.equal(changed.document.sources[0]!.originalId,'recording');
  assert.deepEqual(reopened.sources[0]!.document,changed.document.sources[0]!.document);
  assert.deepEqual(reopened.sources[0]!.document.groups,take.groups);
  assert.deepEqual(reopened.sources[0]!.document.bindings,take.bindings);
  assert.deepEqual(reopened.timing,project.timing);
  assert.equal(written(reopened).notes.size,2);
  assert.ok(inspectScoreDocument(scoreOwnerView(reopened,source.id)).annotations.some(value=>value.kind==='lyric' && value.noteId===b.noteId && value.runs.some(run=>run.text==='hold')));
  assert.equal(parseMusicXml(scoreOwnerView(reopened).xml,true).getElementsByTagName('sound')[0]?.getAttribute('tempo'),'96');
  await assert.rejects(exportScoreMidi(reopened),error=>{
    assert.ok(error instanceof Error && 'code' in error && error.code==='invalid-edit');
    assert.match(error.message,reason);
    assert.deepEqual(scoreOwnerView(reopened).diagnostics,['displayMessage' in error && error.displayMessage]);
    return true;
  });
  const repeated = projectFromLeaf(take);
  const backing = repeated.sources[0]!;
  backing.document.xml = take.xml.replace('</attributes>','</attributes><barline location="left"><repeat direction="forward"/></barline><sound soft-pedal="yes"/>')
    .replace('</measure></part>','<barline location="right"><repeat direction="backward"/></barline></measure></part>');
  Object.assign(repeated.occurrences[0]!,{sourceStart:'1',sourceEnd:'12'});
  const repeatedEditor = await createScoreOwnerEditor(repeated);
  assert.ok(repeatedEditor.documentView().diagnostics?.length);
  const updated = await repeatedEditor.apply([{type:'set-lyric',noteId:a.noteId,verse:'1',text:'start'}],0,{sourceId:backing.id});
  const portable = open(exportScoreOwnerXml(updated.document));
  assert.ok(portable.version===3 && updated.document.version===3);
  assert.deepEqual(portable.sources[0]!.document,updated.document.sources[0]!.document);
  assert.ok(written(portable).notes.size>=2);
  await assert.rejects(exportScoreMidi(portable),reason);
});

test('re-entering a take restores its implicit regular staff even when the opening contains only a capo patch', async () => {
  const xml=score(setup(details('<capo>2</capo>','2')) + note('a',2), setup(role('alternate')) + note('b',2));
  const owner=projectFromLeaf(leaf(xml));
  const first=owner.occurrences[0]!;
  owner.occurrences.push({...first,id:'again',laneId:first.id,at:'3'});
  const full=exportScoreOwnerXml(owner), standard=detach(full);
  assert.deepEqual(await performed(standard),[[64,'0','1',80,64],[64,'3','4',80,64]]);
  assert.deepEqual(await performed(open(full)),await performed(standard));
  assert.deepEqual([...written(standard).notes.values()].filter(n=>n.view.kind==='pitched').map(n=>[n.alternate,n.view.staff]),[[false,2],[true,2],[false,2],[true,2]]);
});

test('control restoration reads the last pedal value in musical time across a backup', async () => {
  const xml=score(note('a',1) + sound('damper-pedal="no"',1) + backward(1) + sound('damper-pedal="yes"',1) + note('b',2).replace('<step>E','<step>G'));
  const owner=projectFromLeaf(leaf(xml)), first=owner.occurrences[0]!;
  owner.occurrences.push({...first,id:'again',laneId:first.id,at:'1'});
  const controls=(await events(detach(exportScoreOwnerXml(owner)))).filter(e=>e.type==='controller');
  assert.deepEqual(controls.map(e=>[e.at,e.value]),[[0,127],[1,0],[1,127],[2,0]]);
});

test('a part-wide pedal survives when every bound attack is on an alternate staff', async () => {
  const take=bindTake(scorePerformanceView((await importClipScore(capturedNotes,{title:'Pedal',grid:'1/16',sourceEndBeat:2})).document));
  take.xml=take.xml.replace('<staves>2</staves>','<staves>2</staves>'+role('alternate','1')).replace('</attributes>','</attributes><sound damper-pedal="yes"/>');
  const played=await events(take);
  assert.deepEqual(played.filter(e=>e.type==='controller').map(e=>[e.controllerType,e.value]),[[64,127]]);
  assert.deepEqual(await performed(take),[]);
});

test('an alternate staff instrument change does not reserve its channel ahead of an ordinary unison',async () => {
  const program = '<midi-instrument id="g"><midi-channel>1</midi-channel></midi-instrument>';
  const xml=score(setup(role('alternate')) + sound('',2,0,program) + note('a',1) + backward(1) + note('b',1))
    .replace('</part-name>','</part-name><score-instrument id="g"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="g"><midi-program>1</midi-program></midi-instrument>');
  assert.deepEqual((await events(open(xml))).filter(e=>e.type==='noteOn').map(e=>e.channel),[0,1]);
});

test('a window keeps both printed unison tie chains while only the ordinary chain sustains the E4',async () => {
  const tied=(id:string,staff:number,edge:string) => note(id,staff,1,'<notations><tied type="'+edge+'" number="1"/></notations>')
    .replace('<voice>','<tie type="'+edge+'"/><voice>');
  const source=leaf(score(setup(role('alternate')) + tied('a',1,'start') + tied('b',1,'stop') + backward(2) + tied('aa',2,'start') + tied('bb',2,'stop')));
  const owner=projectFromLeaf(source);
  Object.assign(owner.occurrences[0]!,{sourceStart:'0',sourceEnd:'2'});
  const standard=detach(exportScoreOwnerXml(owner));
  assert.deepEqual(await performed(standard),[[64,'0','2',80,64]]);
  const printed=inspectScoreDocument(standard);
  const staffByNote=new Map(printed.notes.map(note=>[note.id,note.staff]));
  assert.deepEqual(printed.annotations.flatMap(span => span.kind==='tie' && 'noteId' in span.start && 'noteId' in span.end
    ? [[staffByNote.get(span.start.noteId),staffByNote.get(span.end.noteId)]] : []),[[1,1],[2,2]]);
});

test('imported alternate visual ties survive a crop and can be removed without introducing sound marks', async () => {
  const source=leaf(score(setup(role('alternate')) + note('a',2,1,'<notations><tied type="start"/></notations>') +
    note('b',2,1,'<notations><tied type="stop"/></notations>')));
  const owner=projectFromLeaf(source);
  Object.assign(owner.occurrences[0]!,{sourceStart:'0',sourceEnd:'2'});
  const standard=detach(exportScoreOwnerXml(owner));
  assert.equal(inspectScoreDocument(standard).annotations.filter(a=>a.kind==='tie').length,1);
  const editor=await createScoreEditor(source);
  const id=inspectScoreDocument(source).annotations.find(a=>a.kind==='tie')!.id;
  const changed=await editor.apply([{type:'delete-annotation',annotationId:id}],0);
  assert.equal(inspectScoreDocument(changed.document).annotations.filter(a=>a.kind==='tie').length,0);
  assert.equal(parseMusicXml(changed.document.xml).getElementsByTagName('tie').length,0);
});

test('section placement and the tempo of a retained conductor share the ordinary clock with an alternate grace', async () => {
  const grace='<note id="tab-grace"><grace make-time="1"/><pitch><step>D</step><octave>4</octave></pitch><voice>2</voice><staff>2</staff></note>';
  const conductor=leaf(score(setup(role('alternate'))+note('beat',1)+backward(1)+grace+note('tab',2)+sound('tempo="90"')));
  const editor=await createScoreOwnerEditor(conductor);
  assert.deepEqual(editor.sectionAnchorBeats,{});
  const marked=await editor.apply([{type:'add-section',at:'1/2',text:'Entry'}],0);
  const mark=inspectScoreDocument(editor.documentView()).annotations.find(a=>a.kind==='rehearsal');
  assert.equal(mark?.at,'1/2');
  assert.equal((await events(marked.document)).find(e=>e.type==='marker')?.at,0.5);
  const owner=projectFromLeaf(conductor);
  owner.sources.push({id:'active',document:scorePerformanceView(leaf(score(note('new',1,3))))});
  owner.occurrences=[{id:'new',sourceId:'active'}];
  assert.deepEqual((await events(owner)).filter(e=>e.type==='setTempo' && e.microsecondsPerBeat===666667).map(e=>e.at),[1]);
});

test('a cropped dynamic resumes on the first regular beat until a later eligible dynamic supersedes it', async () => {
  for (const [change, wanted] of [
    ['',36], ['<sound dynamics="70"/>',63], [sound('dynamics="99"'),36],
  ] as const) {
    const native=leaf(score(setup(role('regular')) + sound('dynamics="40"') + note('before',2),
      setup(role('alternate')) + change + note('copy',2) + setup(role('regular')) + note('after',2)));
    const owner=projectFromLeaf(native);
    Object.assign(owner.occurrences[0]!,{sourceStart:'1',sourceEnd:'3'});
    const full=exportScoreOwnerXml(owner);
    for (const material of [open(full),detach(full)]) assert.deepEqual(await performed(material),[[64,'1','2',wanted,64]]);
  }
});

test('a retained offset direction keeps its words and global tempo when its alternate target falls outside the cut',async () => {
  const native=leaf(score(setup(role('regular')) + sound('tempo="90" soft-pedal="yes" dynamics="10"',2,1) + note('first',1),setup(role('alternate')) + note('second',1)));
  const owner=projectFromLeaf(native);
  Object.assign(owner.occurrences[0]!,{sourceStart:'0',sourceEnd:'1'});
  const full=exportScoreOwnerXml(owner), standard=detach(full);
  assert.ok(inspectScoreDocument(standard).annotations.some(a=>a.kind==='words' && a.text==='Pedal'));
  for (const material of [open(full),standard]) {
    const output=await events(material);
    assert.ok(output.some(e=>e.type==='setTempo' && e.at===1 && e.microsecondsPerBeat===666667));
    assert.deepEqual(output.filter(e=>e.type==='controller'),[]);
  }
});

test('reentry restores the canonical implicit channel without reserving a new route for the first attack',async () => {
  const definition='<score-instrument id="g"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="g"><midi-program>1</midi-program></midi-instrument>';
  const channel=(staff:number,value:number)=>sound('',staff,0,'<midi-instrument id="g"><midi-channel>'+value+'</midi-channel></midi-instrument>');
  for (const withAlternate of [false,true]) for (const repeat of [false,true]) {
    const xml=score(setup(role('alternate'))+(repeat?'<barline location="left"><repeat direction="forward"/></barline>':'') +
      (withAlternate?channel(2,1):'')+note('a',1),channel(1,3)+note('b',1)+(repeat?'<barline location="right"><repeat direction="backward"/></barline>':''))
      .replace('</part-name>','</part-name>'+definition);
    const owner=projectFromLeaf(leaf(xml)), first=owner.occurrences[0]!;
    if (repeat) Object.assign(first,{sourceStart:'0',sourceEnd:'4'});
    else owner.occurrences.push({...first,id:'again',laneId:first.id,at:'2'});
    const full=exportScoreOwnerXml(owner);
    const channels=async(material:ScoreOwnerDocument)=>(await events(material)).filter(e=>e.type==='noteOn').map(e=>e.channel);
    for (const material of [open(full),detach(full)]) assert.deepEqual(await channels(material),[0,2,0,2]);
    if (repeat && withAlternate) {
      owner.occurrences.push({...first,id:'other',at:'4'});
      const joined=exportScoreOwnerXml(owner);
      for (const material of [open(joined),detach(joined)]) assert.deepEqual(await channels(material),[0,2,0,2,1,2,1,2]);
    }
  }
});

test('all-alternate sustained Clip bindings ignore fragment cue differences and keep their captured identity and expression',async () => {
  const [fields]=capturedNotes;
  const take=scorePerformanceView((await importClipScore([{...fields!,startTime:0,duration:5}],{title:'Sustain',grid:'1/16'})).document);
  const [first,second]=take.bindings;
  assert.ok(first && second && first.source.sourceId===second.source.sourceId);
  const doc=parseMusicXml(take.xml);
  const tail=doc.getElementById(second.noteId)!;
  tail.insertBefore(doc.createElementNS(tail.namespaceURI,'cue'),tail.firstChild);
  take.xml=serializeMusicXml(doc).replace('</attributes>',role('alternate','')+'</attributes>');
  const reopened=open(exportScoreOwnerXml(take));
  assert.ok(reopened.version===2 && reopened.groups[0]?.kind==='clip');
  assert.deepEqual(await performed(reopened),[]);
  assert.deepEqual((await events(reopened)).filter(e=>e.type==='noteOn'||e.type==='noteOff'),[]);
  assert.deepEqual(await projectLinkedClip(reopened,first.source.groupId,'P1'),[{...reopened.groups[0].sources[0],muted:true}]);
});

test('the printed pedal, explicit sound and following take each retain their own playback positions at a cut',async () => {
  const mark='<direction-type><pedal type="start" line="yes"/></direction-type>';
  for (const [written,attrs,offset,nativeCC,firstCC] of [
    ['', 'soft-pedal="yes"', 1, [[0,64,127]], [[0,64,127],[1,64,0]]],
    ['<offset sound="no">1</offset>', 'soft-pedal="yes"', 1, [[0,64,127]], [[0,64,127],[1,64,0]]],
    ['<offset sound="yes">1</offset>', 'soft-pedal="yes"', 0, [[0,67,127]], [[0,67,127]]],
    ['', 'damper-pedal="yes"', 1, [], []],
  ] as const) {
    const direction='<direction><direction-type><words>Ped</words></direction-type>'+mark+written+'<staff>2</staff><sound tempo="90" '+attrs+'><offset>'+offset+'</offset></sound></direction>';
    const source=leaf(score(setup(role('regular'))+direction+note('a',2),setup(role('alternate'))+note('b',1)));
    const cc = async (material:ScoreOwnerDocument)=>(await events(material)).flatMap(e=>e.type==='controller'?[[e.at,e.controllerType,e.value]]:[]);
    assert.deepEqual(await cc(source),nativeCC);
    const owner=projectFromLeaf(source), entry=owner.occurrences[0]!;
    Object.assign(entry,{sourceStart:'0',sourceEnd:'1'});
    const standard=detach(exportScoreOwnerXml(owner));
    assert.deepEqual(await cc(owner),firstCC);
    assert.deepEqual(await cc(standard),firstCC);
    assert.ok(inspectScoreDocument(standard).annotations.some(a=>a.kind==='words' && a.text==='Ped'));
    assert.ok(inspectScoreDocument(standard).annotations.some(a=>a.kind==='endpoint' && a.spanKind==='pedal'));
    const tempos=(await events(standard)).filter(e=>e.type==='setTempo' && e.microsecondsPerBeat===666667);
    assert.deepEqual(tempos.map(e=>e.at),[offset]);
    if (attrs==='damper-pedal="yes"') {
      owner.occurrences.push({...entry,id:'again',laneId:entry.id,at:'1'});
      const joined=detach(exportScoreOwnerXml(owner));
      assert.deepEqual(await cc(joined),[]);
      assert.deepEqual(await performed(joined),[[64,'0','1',80,64],[64,'1','2',80,64]]);
    }
  }
});

test('strictly outside explicit sound leaves the original pedal available to the standalone reader at its written position',async () => {
  const direction='<direction id="ped-direction"><direction-type><words>Ped</words></direction-type><direction-type><pedal id="ped-start" type="start" line="yes" default-y="-65"/></direction-type><staff>2</staff><sound damper-pedal="yes" tempo="90"><offset>2</offset></sound></direction>';
  const native=leaf(score(setup(role('regular'))+direction+note('first',1),note('middle',2),setup(role('alternate'))+note('last',1)));
  const owner=projectFromLeaf(native);
  Object.assign(owner.occurrences[0]!,{sourceStart:'0',sourceEnd:'1'});
  const full=exportScoreOwnerXml(owner), reopened=open(full), standard=detach(full);
  assert.ok(reopened.version===3);
  assert.deepEqual(reopened.occurrences,owner.occurrences);
  assert.equal(reopened.sources[0]!.document.xml,owner.sources[0]!.document.xml);
  const playback=async(material:ScoreOwnerDocument)=>{
    const track=await events(material);
    return {
      pedal:track.flatMap(e=>e.type==='controller' && e.controllerType===64 ? [[e.at,e.value]] : []),
      tempo:track.flatMap(e=>e.type==='setTempo' && e.microsecondsPerBeat===666667 ? [e.at] : []),
      end:Math.max(...track.filter(e=>e.type==='endOfTrack').map(e=>e.at)),
    };
  };
  assert.deepEqual(await playback(native),{pedal:[],tempo:[2],end:3});
  for (const project of [owner,reopened]) assert.deepEqual(await playback(project),{pedal:[],tempo:[],end:1});
  assert.deepEqual(await playback(standard),{pedal:[[0,127]],tempo:[],end:1});
  const index=written(standard);
  assert.deepEqual([...index.notes.values()].map(n=>[n.view.at,n.view.duration,n.alternate]),[['0','1',false]]);
  const mark=index.annotations.endpoints.find(entry=>entry.element.localName==='pedal')!;
  assert.equal(mark.view.position.staff,2);
  assert.equal(mark.view.at,'0');
  const projectedId=owner.occurrences[0]!.id.replaceAll('-','.')+'-ls-window.0.ped-start';
  assert.equal(mark.view.id,projectedId);
  const original=parseMusicXml(native.xml,true).getElementById('ped-start')!;
  const printed=mark.element.cloneNode(true) as typeof mark.element;
  printed.setAttribute('id','ped-start');
  assert.ok(printed.isEqualNode(original));
});

test('a cropped direction or standalone sound emits only its retained explicit events, while an uncropped leaf keeps its control tail',async()=>{
  for (const standalone of [true,false]) {
    const tail='<sound tempo="90" soft-pedal="yes"><offset>2</offset></sound>';
    const xml=standalone ? tail : '<direction><direction-type><words>Ped</words></direction-type><staff>1</staff>'+tail+'</direction>';
    const native=leaf(score(xml+note('first',1))), owner=projectFromLeaf(native);
    Object.assign(owner.occurrences[0]!,{sourceStart:'0',sourceEnd:'1'});
    const written=detach(exportScoreOwnerXml(owner));
    const nativeEvents=await events(native);
    assert.deepEqual(nativeEvents.flatMap(e=>e.type==='controller'?[e.at]:[]),[2]);
    assert.ok(nativeEvents.some(e=>e.type==='setTempo' && e.at===2 && e.microsecondsPerBeat===666667));
    const derived=await events(written);
    assert.deepEqual(derived.filter(e=>e.type==='controller'),[]);
    assert.deepEqual(derived.filter(e=>e.type==='setTempo' && e.microsecondsPerBeat===666667),[]);
    assert.equal(Math.max(...derived.filter(e=>e.type==='endOfTrack').map(e=>e.at)),1);
  }
});

const retainedMetronome = (id:string, glyph:string, offset = 4) =>
  '<direction><direction-type><metronome id="'+id+'" parentheses="yes">'+glyph+'</metronome></direction-type><staff>2</staff>' +
  '<sound tempo="90" soft-pedal="yes"><offset>'+offset+'</offset></sound></direction>';
const quarter90 = '<beat-unit>quarter</beat-unit><per-minute>90</per-minute>';
const relation = '<beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit>';

async function localPerformance(owner:ScoreOwnerDocument) {
  const output = await events(owner);
  const program = new Map<number,number>();
  return {
    notes:output.flatMap(e=>e.type==='noteOn' || e.type==='noteOff' ? [[e.type,e.at,e.channel,e.noteNumber,e.velocity]] : []),
    controls:output.flatMap(e=>e.type==='controller' ? [[e.at,e.channel,e.controllerType,e.value]] : []),
    programs:output.flatMap(e=>{
      if (e.type!=='programChange' || program.get(e.channel)===e.programNumber) return [];
      program.set(e.channel,e.programNumber);
      return [[e.at,e.channel,e.programNumber]];
    }),
    ...decodedTempo(output),
  };
}

test('windowed local controls keep their sounding beat when the printed words fall on either side of the cut',async()=>{
  for (const [anchor,offset,start,end,adjacent] of [
    [2,-1,2,3,true], [0,2,1,3,false], [3,-1,1,3,false],
    [0,1,1,3,false], [1,2,1,3,false],
  ] as const) {
    const mark=sound('soft-pedal="yes" dynamics="20"',1,offset).replace('<direction>','<direction id="mark">');
    const native=leaf(score(...['C','D','E','F'].map((step,i)=>(anchor===i?mark:'')+note(step,1).replace('<step>E','<step>'+step))));
    const owner=projectFromLeaf(native), first=owner.occurrences[0]!;
    const crop={sourceStart:String(start),sourceEnd:String(end)};
    if (adjacent) {
      Object.assign(first,{sourceStart:'0',sourceEnd:'1'});
      owner.occurrences.push({...first,...crop,id:'again',laneId:first.id,at:'1'});
    } else Object.assign(first,crop);
    const file=exportScoreOwnerXml(owner), reopened=open(file), standard=detach(file);
    assert.ok(reopened.version===3);
    assert.deepEqual(reopened.sources[0]!.document.xml,owner.sources[0]!.document.xml);
    const expected=await localPerformance(owner), attack=anchor+offset;
    const at=adjacent ? 1 : attack-start;
    assert.deepEqual(expected.controls,attack===end ? [] : [[at,0,67,127]]);
    assert.deepEqual(expected.notes.filter(e=>e[0]==='noteOn').map(e=>[e[1],e[3],e[4]]),
      [[0,adjacent?60:62,at===0?18:80],[1,64,attack===end?80:18]]);
    assert.equal(expected.end,2);
    for (const copy of [reopened,standard]) assert.deepEqual(await localPerformance(copy),expected);
    const words=inspectScoreDocument(standard).annotations.filter(a=>a.kind==='words' && a.text==='Pedal');
    assert.equal(words.length,Number(start<=anchor && anchor<end));
    if (words.length) assert.ok(Array.from(parseMusicXml(standard.xml,true).getElementsByTagName('direction')).some(d=>d.getAttribute('id')?.endsWith('ls-window.0.mark')));
  }
});

test('displaced controls use the active repeat pass, sounding staff and native instrument destination',async()=>{
  const definition='<score-instrument id="g"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="g"><midi-channel>4</midi-channel><midi-program>8</midi-program></midi-instrument>';
  const patch='<midi-instrument id="g"><midi-program>17</midi-program></midi-instrument>';
  for (const [pass,staffType,plays] of [[1,'regular',false],[2,'alternate',false],[2,'regular',true]] as const) {
    const mark=sound('soft-pedal="yes" dynamics="20" time-only="'+pass+'"',2,-1,patch);
    const native=leaf(score('<barline location="left"><repeat direction="forward"/></barline>'+note('C',1),
      setup(role('regular'))+note('D',1),setup(role(staffType))+note('E',2)+backward(1)+note('G',1).replace('<step>E','<step>G'),
      mark+note('F',1)+'<barline location="right"><repeat direction="backward"/></barline>').replace('</part-name>','</part-name>'+definition));
    const owner=projectFromLeaf(native);
    Object.assign(owner.occurrences[0]!,{sourceStart:'5',sourceEnd:'7'});
    const file=exportScoreOwnerXml(owner), expected=await localPerformance(owner);
    assert.deepEqual(expected.controls.filter(e=>e[0]===1),plays ? [[1,3,67,127]] : []);
    assert.deepEqual(expected.programs.filter(e=>e[0]===1),plays ? [[1,3,16]] : []);
    assert.deepEqual(expected.notes.filter(e=>e[0]==='noteOn' && e[1]===1).map(e=>[e[3],e[4]]).sort(),
      staffType==='alternate' ? [[67,80]] : [[64,plays?18:80],[67,80]]);
    for (const copy of [open(file),detach(file)]) assert.deepEqual(await localPerformance(copy),expected);
    owner.occurrences[0]!.sourceStart='1';
    const across=exportScoreOwnerXml(owner), both=await localPerformance(owner);
    for (const copy of [open(across),detach(across)]) assert.deepEqual(await localPerformance(copy),both);
  }
});

async function pedalRoutes(material:ScoreOwnerDocument) {
  const midi=parseMidi(await exportScoreMidi(material));
  const ordered=midi.tracks.flatMap(track=>{
    let tick=0, port=0;
    return track.flatMap(event=>{
      tick+=event.deltaTime;
      if (event.type==='portPrefix') port=event.port;
      return event.type==='noteOn' || event.type==='controller' || event.type==='programChange' ? [{event,port,at:tick/midi.header.ticksPerBeat!}] : [];
    });
  }).sort((a,b)=>a.at-b.at);
  const state=new Map<string,Map<number,number>>();
  const programs=new Map<string,number>();
  const controls:number[][]=[], notes:{at:number;port:number;channel:number;pitch:number;soft:number;setup:number[]}[]=[];
  for (const {at,port,event} of ordered) {
    const route=port+':'+event.channel, fields=state.get(route)??new Map<number,number>();
    if (event.type==='controller') {
      controls.push([at,port,event.channel,event.controllerType,event.value]);
      fields.set(event.controllerType,event.value);
      state.set(route,fields);
    } else if (event.type==='programChange') programs.set(route,event.programNumber);
    else notes.push({at,port,channel:event.channel,pitch:event.noteNumber,soft:fields.get(67)??0,
      setup:[programs.get(route)??0,(fields.get(0)??0)*128+(fields.get(32)??0),fields.get(7)??100,fields.get(10)??64]});
  }
  return {controls,notes};
}

test('a physical pedal remains with its port and channel across an instrument switch, crop entry and repeat jump',async()=>{
  const definition='<score-instrument id="g"><instrument-name>Keys</instrument-name></score-instrument><midi-device port="3"/><midi-instrument id="g"><midi-channel>1</midi-channel></midi-instrument>';
  const channel=(n:number,setup:string)=>'<sound><midi-instrument id="g"><midi-channel>'+n+'</midi-channel>'+setup+'</midi-instrument></sound>';
  const pitch=(step:string)=>note(step,1).replace('<step>E','<step>'+step).replace('<voice>','<instrument id="g"/><voice>');
  for (const repeat of [false,true]) for (const three of [false,true]) for (const patch of [false,true]) {
    const source=leaf(score((repeat?'<barline location="left"><repeat direction="forward"/></barline>':'')+'<sound soft-pedal="yes"/>'+pitch('C'),
      channel(4,patch?'<midi-bank>7</midi-bank><midi-program>9</midi-program><volume>40</volume><pan>-45</pan>':'')+pitch('D'),
      (three?'<sound soft-pedal="30"/>'+channel(7,patch?'<midi-program>12</midi-program><volume>75</volume>':''):'')+'<sound soft-pedal="50"/>'+pitch('E'),
      pitch('F')+(repeat?'<barline location="right"><repeat direction="backward"/></barline>':''))
      .replace('</part-name>','</part-name>'+definition));
    const project=projectFromLeaf(source), first=project.occurrences[0]!;
    for (const start of repeat?[3,5]:[3]) {
      Object.assign(first,{sourceStart:String(start),sourceEnd:repeat?'7':'4'});
      const full=exportScoreOwnerXml(project), expected=await pedalRoutes(project);
      const pedals=(events:number[][])=>events.filter(e=>e[3]===67);
      if (start===3) assert.deepEqual(pedals(expected.controls).filter(e=>e[0]===0),!repeat ? [[0,2,three?6:3,67,64]] :
        three ? [[0,2,0,67,127],[0,2,3,67,38],[0,2,6,67,64]] : [[0,2,0,67,127],[0,2,3,67,64]]);
      if (repeat) assert.equal(expected.notes.find(n=>n.pitch===62)?.soft,0);
      if (repeat && patch) assert.deepEqual(expected.notes.find(n=>n.pitch===62)?.setup,[8,6,51,32]);
      for (const material of [open(full),detach(full)]) {
        const actual=await pedalRoutes(material);
        assert.deepEqual(actual.notes,expected.notes);
        assert.deepEqual(patch ? pedals(actual.controls) : actual.controls,patch ? pedals(expected.controls) : expected.controls);
      }
    }
  }
});

test('printed windows keep complete pedal broadcasts and diagnose independent physical values beside them',async()=>{
  const declaration='<score-instrument id="g"><instrument-name>G</instrument-name></score-instrument><score-instrument id="h"><instrument-name>H</instrument-name></score-instrument>'+
    '<midi-instrument id="g"><midi-channel>1</midi-channel></midi-instrument><midi-instrument id="h"><midi-channel>6</midi-channel></midi-instrument>';
  const change='<sound><midi-instrument id="g"><midi-channel>4</midi-channel></midi-instrument></sound>';
  const key=(step:string,id='g',length=2)=>note('key-'+step,1,length).replace('<step>E','<step>'+step).replace('<voice>','<instrument id="'+id+'"/><voice>');
  for (const [moving,held] of [[false,false],[true,false],[true,true]] as const) {
    const name=held?'damper-pedal':'soft-pedal', cc=held?64:67;
    const source=leaf(score('<attributes><divisions>2</divisions></attributes><barline location="left"><repeat direction="forward"/></barline><sound '+name+'="yes"/>'+key('C'),
      (moving?change:'')+key('D'),'<direction id="mark"><direction-type><words id="pedal-words">Pedal</words></direction-type><sound '+name+'="'+(held?'yes':'50')+'"/></direction>'+key('E'),
      key('F')+(held?backward(2)+key('B','h',1):'')+'<barline location="right"><repeat direction="backward"/></barline>').replace('</part-name>','</part-name>'+declaration));
    const owner=projectFromLeaf(source);
    if (held) owner.timing={tempo:[{id:'opening',at:'0',bpm:96}]};
    else Object.assign(owner.occurrences[0]!,{sourceStart:'3',sourceEnd:'7',at:'2'});
    const full=exportScoreOwnerXml(owner), reopened=open(full), standard=detach(full);
    assert.ok(reopened.version===3);
    assert.deepEqual(reopened.sources[0]!.document.xml,owner.sources[0]!.document.xml);
    assert.ok(inspectScoreDocument(standard).annotations.some(a=>a.kind==='words' && a.id.endsWith('pedal-words')));
    const state=await pedalRoutes(owner), printed=await pedalRoutes(standard);
    assert.deepEqual(await pedalRoutes(reopened),state);
    const missing=scoreOwnerView(owner).diagnostics?.flatMap(d=>typeof d==='object' && 'controller' in d.values ?
      [[d.values.part,d.values.beat,d.values.port,d.values.channel,d.values.controller,d.values.value]]:[])??[];
    if (!moving) {
      assert.deepEqual(missing,[]);
      assert.deepEqual(printed,state);
      continue;
    }
    const omitted=held?[[4,0,3,cc,0]]:[[2,0,0,cc,127],[3,0,3,cc,0]];
    assert.deepEqual(missing,omitted.map(([at,port,chan,c,v])=>['P1',String(at),port!+1,chan!+1,c,v]));
    assert.deepEqual(printed.controls,state.controls.filter(e=>!omitted.some(o=>o.every((n,i)=>n===e[i]))));
    assert.deepEqual(printed.notes.map(n=>[n.at,n.channel,n.pitch]),state.notes.map(n=>[n.at,n.channel,n.pitch]));
    if (held) {
      assert.ok(printed.notes.some(n=>n.at===3 && n.channel===5 && n.pitch===71));
      assert.ok((await events(standard)).some(e=>e.type==='noteOff' && e.channel===5 && e.noteNumber===71 && e.at===3.5));
      assert.deepEqual(printed.controls.filter(e=>e[0]===4 && e[2]===5 && e[3]===64).map(e=>e[4]),[127]);
    }
  }
});

test('window entry broadcasts to the two receiving channels when the same instrument last wrote both values',async()=>{
  const definitions='<score-instrument id="g"><instrument-name>G</instrument-name></score-instrument><score-instrument id="h"><instrument-name>H</instrument-name></score-instrument>'+
    '<midi-instrument id="g"><midi-channel>1</midi-channel></midi-instrument><midi-instrument id="h"><midi-channel>6</midi-channel></midi-instrument>';
  const soft='<sound soft-pedal="yes"/>', route=(ch:number)=>'<sound><midi-instrument id="h"><midi-channel>'+ch+'</midi-channel></midi-instrument></sound>';
  const key=(id:string,step:string,voice:string)=>note(id,1).replace('<step>E','<step>'+step).replace('<voice>','<instrument id="'+voice+'"/><voice>');
  for (const later of [false,true]) {
    const realRoute=(ch:number)=>route(ch).replace('id="h"','id="g"');
    const bars=[(later?realRoute(1):'')+route(1)+soft+key('a','C','g'),route(6)+soft+key('b','D','h'),
      route(1)+soft+key('c','E','g'),route(6)+(later?realRoute(4):'')+key('d','C','g'),
      key('f','F','g')+key('h-last','A','h').replace('<pitch>','<chord/><pitch>')];
    if (later) bars.push(realRoute(1)+key('last','G','g'));
    const xml=score(...bars).replace('</part-name>','</part-name>'+(later?definitions.replace('<midi-channel>1','<midi-channel>2'):definitions));
    const project=projectFromLeaf(leaf(xml));
    Object.assign(project.occurrences[0]!,{sourceStart:'4',sourceEnd:later?'6':'5'});
    const full=exportScoreOwnerXml(project), expected=await pedalRoutes(project);
    assert.deepEqual(expected.controls,[[0,0,0,67,127],[0,0,5,67,127]]);
    assert.deepEqual(expected.notes.map(n=>[n.at,n.pitch,n.channel,n.soft]),
      later?[[0,65,3,0],[0,69,5,127],[1,67,0,127]]:[[0,65,0,127],[0,69,5,127]]);
    for (const owner of [project,open(full),detach(full)]) {
      assert.deepEqual(scoreOwnerView(owner).diagnostics??[],[]);
      assert.deepEqual(await pedalRoutes(owner),expected);
      const output=await events(owner);
      assert.deepEqual(output.flatMap(e=>e.type==='noteOff'?[[e.at,e.noteNumber,e.channel]]:[]),
        later?[[1,65,3],[1,69,5],[2,67,0]]:[[1,65,0],[1,69,5]]);
      assert.ok(output.filter(e=>e.type==='endOfTrack').every(e=>e.at===(later?2:1)));
    }
  }
});

test('pedal releases follow the completed window clock through trailing silence, repeat visits and grace insertion',async()=>{
  const pedal='<sound damper-pedal="yes"/>';
  const free=note('c',1).replace('<step>E','<step>C'), simple=score(pedal+free);
  const grace='<note id="grace"><grace make-time="1"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><staff>1</staff></note>';
  const made=score('<attributes><divisions>2</divisions></attributes>'+pedal+grace+free.replace('<duration>1','<duration>2'));
  const start='<barline location="left"><repeat direction="forward"/></barline>', stop='<barline location="right"><repeat direction="backward"/></barline>';
  const primary=score(start+pedal+free+'<forward><duration>1</duration></forward>'+stop);
  const parts=primary.replace('</part-list>','<score-part id="P2"><part-name>Bass</part-name></score-part></part-list>')
    .replace('</score-partwise>','<part id="P2"><measure number="1">'+start+pedal+note('bass',1,2)+stop+'</measure></part></score-partwise>');
  for (const [xml,end,channels] of [[simple,1,1],[simple,2,1],[made,3,1],[parts,6,2]] as const) {
    const project=projectFromLeaf(leaf(xml));
    Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:String(end)});
    const full=exportScoreOwnerXml(project);
    async function sequence(owner:ScoreOwnerDocument) {
      const output=await events(owner);
      return {
        controls:output.flatMap(e=>e.type==='controller'?[[e.at,e.channel,e.controllerType,e.value]]:[]),
        notes:output.flatMap(e=>e.type==='noteOn'||e.type==='noteOff'?[[e.at,e.type,e.channel,e.noteNumber,e.velocity]]:[]),
        ends:[...new Set(output.flatMap(e=>e.type==='endOfTrack'?[e.at]:[]))],
      };
    }
    const expected=await sequence(project);
    assert.deepEqual(expected.ends,[end]);
    assert.deepEqual(expected.controls.filter(c=>c[0]===end),Array.from({length:channels},(_,i)=>[end,i,64,0]));
    if (end===2) assert.deepEqual(expected.notes.map(n=>[n[0],n[1]]),[[0,'noteOn'],[1,'noteOff']]);
    for (const owner of [open(full),detach(full)]) assert.deepEqual(await sequence(owner),expected);
  }
});

test('a grace-only window keeps the opening pedal and identifies a release outside the reader’s written clock',async()=>{
  const grace='<note id="grace"><grace make-time="2"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice></note>';
  const source=leaf(score('<sound damper-pedal="yes"/>'+grace+note('main',1)));
  const project=projectFromLeaf(source);
  Object.assign(project.occurrences[0]!,{sourceStart:'0',sourceEnd:'1'});
  const full=exportScoreOwnerXml(project), reopened=open(full), standard=detach(full);
  assert.ok(reopened.version===3);
  assert.equal(reopened.sources[0]!.document.xml,project.sources[0]!.document.xml);
  for (const material of [project,reopened,standard]) {
    const output=await events(material);
    assert.deepEqual(output.flatMap(e=>e.type==='controller'?[[e.at,e.channel,e.controllerType,e.value]]:[]),
      material===standard?[[0,0,64,127]]:[[0,0,64,127],[1,0,64,0]]);
    assert.deepEqual(output.flatMap(e=>e.type==='noteOn'||e.type==='noteOff'?[[e.at,e.type,e.noteNumber]]:[]),[[0,'noteOn',62],[1,'noteOff',62]]);
    assert.equal(Math.max(...output.filter(e=>e.type==='endOfTrack').map(e=>e.at)),1);
  }
  const diagnostics=scoreOwnerView(reopened).diagnostics??[];
  assert.equal(diagnostics.length,1);
  const d=diagnostics[0]!;
  assert.ok(typeof d==='object');
  assert.match(d.source,/reader cannot place/u);
  assert.deepEqual(d.values,{part:'P1',beat:'1',controller:64,value:0,port:1,channel:1});
});

async function tempoState(material:ScoreOwnerDocument) {
  return decodedTempo(await events(material));
}
function decodedTempo(output:Awaited<ReturnType<typeof events>>) {
  const periods=new Map<number,number>([[0,500000]]);
  for(const event of output) if(event.type==='setTempo') periods.set(event.at,event.microsecondsPerBeat);
  let previous=0;
  return {
    tempos:[...periods].sort((a,b)=>a[0]-b[0]).filter(([,p])=>{const changed=p!==previous;previous=p;return changed;}),
    end:Math.max(...output.filter(e=>e.type==='endOfTrack').map(e=>e.at)),
  };
}

test('cropped numeric and metric-equivalence marks retain their engraving and the active default or authored tempo',async()=>{
  for (const initial of [undefined,72]) for (const glyph of [quarter90,relation]) {
    const source=leaf(score(setup(role('regular')) + (initial?'<sound tempo="'+initial+'"/>':'') + retainedMetronome('mark',glyph,2) + note('a',1),note('b',1),setup(role('alternate'))+note('c',1)));
    const owner=projectFromLeaf(source);
    Object.assign(owner.occurrences[0]!,{sourceStart:'0',sourceEnd:'1'});
    const exported=exportScoreOwnerXml(owner), standard=detach(exported), reopened=open(exported);
    assert.ok(reopened.version===3);
    assert.equal(reopened.sources[0]!.document.xml,owner.sources[0]!.document.xml);
    const expected={tempos:[[0, initial?833333:500000]],end:1};
    for(const material of [owner,reopened,standard]) assert.deepEqual(await tempoState(material),expected);
    const before=parseMusicXml(source.xml,true).getElementById('mark')!;
    const after=parseMusicXml(standard.xml,true).getElementsByTagName('metronome')[0]!;
    assert.ok(after.getAttribute('id')!.endsWith('-ls-window.0.mark'));
    after.setAttribute('id','mark');
    assert.ok(before.isEqualNode(after));
  }
});

test('an offset crop uses the active cross-source tempo at the placed beat and leaves later project changes effective',async()=>{
  const authority=leaf(score('<sound tempo="75"/>'+note('first',1),'<sound tempo="100"/>'+note('change',1),'<sound tempo="60"/>'+note('last',1)));
  const local=leaf(score(note('prefix',1),setup(role('regular'))+retainedMetronome('equiv',relation)+note('entry',1),note('exit',1)));
  for(const explicit of [false,true]) {
    const owner=projectFromLeaf(authority);
    owner.sources.push({id:'phrase',document:scorePerformanceView(local)});
    owner.occurrences.push({id:'placed',sourceId:'phrase',at:'1',sourceStart:'1',sourceEnd:'3'});
    if(explicit) owner.timing={tempo:[{id:'initial',at:'0',bpm:80},{id:'changed',at:'1',bpm:96},{id:'ending',at:'2',bpm:108}]};
    const file=exportScoreOwnerXml(owner), standard=detach(file);
    const points=explicit?[[0,750000],[1,625000],[2,555556]]:[[0,800000],[1,600000],[2,1000000]];
    for(const material of [owner,open(file),standard]) assert.deepEqual(await tempoState(material),{tempos:points,end:3});
    const doc=parseMusicXml(standard.xml,true), mark=doc.getElementById('placed-ls-window.0.equiv')!;
    assert.equal(mark.getElementsByTagName('beat-unit')[1]?.textContent,'eighth');
  }
});

test('source repeats and precise recorded tempo changes retain their actual project periods under cropped marks',async()=>{
  const source=leaf(score(setup(role('regular'))+retainedMetronome('first',relation)+note('a',1),
    retainedMetronome('second',quarter90)+note('b',1),note('c',1)));
  const repeated=leaf(score('<barline location="left"><repeat direction="forward"/></barline><sound tempo="75" time-only="1"/><sound tempo="100" time-only="2"/>'+note('beat',1)+'<barline location="right"><repeat direction="backward"/></barline>'));
  const recorded=await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'setTempo',deltaTime:0,microsecondsPerBeat:810123},{type:'noteOn',deltaTime:0,channel:1,noteNumber:60,velocity:80},
    {type:'setTempo',deltaTime:480,microsecondsPerBeat:620321},{type:'noteOff',deltaTime:480,channel:1,noteNumber:60,velocity:64},{type:'endOfTrack',deltaTime:0},
  ]]})),{title:'Tempo backing'});
  for(const [authority,periods] of [[repeated,[800000,600000]],[recorded.document,[810123,620321]]] as const) {
    const owner=projectFromLeaf(authority);
    owner.sources.push({id:'visible',document:scorePerformanceView(source)});
    owner.occurrences=[{id:'window',sourceId:'visible',sourceStart:'0',sourceEnd:'2'}];
    const full=exportScoreOwnerXml(owner);
    for(const material of [owner,open(full),detach(full)]) assert.deepEqual(await tempoState(material),{tempos:[[0,periods[0]],[1,periods[1]]],end:2});
  }
});

test('a notation-only tempo authority keeps its cropped project editable and reports the unavailable performance',async()=>{
  const unsupported=leaf(score('<direction><direction-type><metronome>'+relation+'</metronome></direction-type></direction>'+note('head',1)));
  const owner=projectFromLeaf(unsupported);
  owner.sources.push({id:'phrase',document:scorePerformanceView(leaf(score(retainedMetronome('mark',quarter90)+note('a',1))))});
  owner.occurrences=[{id:'crop',sourceId:'phrase',sourceStart:'0',sourceEnd:'1'}];
  const editor=await createScoreOwnerEditor(owner);
  assert.ok(editor.documentView().diagnostics?.length);
  const changed=await editor.apply([{type:'set-lyric',noteId:'a',verse:'1',text:'mi'}],0,{sourceId:'phrase'});
  assert.equal(changed.document.version,3);
  await assert.rejects(exportScoreMidi(changed.document),/numeric metronome beat and rate/);
});

test('cropping within inserted grace time binds each retained metronome at its actual placed visit',async()=>{
  const grace=(id:string,duration:number)=>'<note id="'+id+'"><grace make-time="'+duration+'"/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><staff>1</staff></note>';
  for (const [shift,repeat] of [[0,false],[1,true]] as const) {
    const conductor=leaf(shift ? score('<sound tempo="72"/>'+note('lead',1),'<sound tempo="96"/>'+grace('short-grace',1)+note('change',1),
      '<sound tempo="100"/>'+grace('full-grace',2)+note('second-visit',1)) :
      score('<sound tempo="72"/>'+note('lead',1)));
    const offsetMark=retainedMetronome('following',quarter90).replace('<staff>2','<offset sound="yes">1</offset><staff>2');
    const local=leaf(score(setup(role('regular'))+(repeat?'<barline location="left"><repeat direction="forward"/></barline>':'')+
      retainedMetronome('entry',relation)+offsetMark+grace('orn',2)+note('main',1)+(repeat?'<barline location="right"><repeat direction="backward"/></barline>':''),note('later',1)));
    const owner=projectFromLeaf(conductor);
    owner.sources.push({id:'phrase',document:scorePerformanceView(local)});
    owner.occurrences.push({id:'placed',sourceId:'phrase',at:String(shift),sourceStart:'1',sourceEnd:repeat?'6':'3'});
    const full=exportScoreOwnerXml(owner), standard=detach(full);
    const expected=shift ? {tempos:[[0,833333],[1,625000],[3,600000]],end:6} : {tempos:[[0,833333]],end:2};
    for(const material of [owner,open(full),standard]) assert.deepEqual(await tempoState(material),expected);
    const doc=parseMusicXml(standard.xml,true), marks=Array.from(doc.getElementsByTagName('metronome'));
    assert.deepEqual(marks.map(mark=>(mark.parentNode!.parentNode! as typeof mark).getElementsByTagName('sound')[0]!.getAttribute('tempo')),shift?['96','100','100','100']:['72','72']);
    assert.deepEqual(marks.map(mark=>mark.getAttribute('id')),repeat?['placed-ls-window.0.entry','placed-ls-window.0.following','placed-ls-window.1.entry','placed-ls-window.1.following']:['placed-ls-window.0.entry','placed-ls-window.0.following']);
  }
});
