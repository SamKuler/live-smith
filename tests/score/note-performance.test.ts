import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { arrangeScore, projectFromLeaf, appendScoreSource, scoreOwnerView } from '../../src/score/project.js';
import { exportScoreMidi, projectXmlPlayback } from '../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../src/score/midi-performance.js';
import { applyLeafScoreEdits } from '../../src/score/leaf-transaction.js';
import { projectScorePerformance } from '../../src/score/midi-export-mixed.js';
import { createPlaybackWindowProjector } from '../../src/score/project-midi-window.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { projectScoreNotes, type PerformanceOrigin } from '../../src/score/note-performance.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml, child, childText, childElements, appendElement, serializeMusicXml } from '../../src/score/xml.js';

const note=(id:string,step:string,duration=1,voice=1)=>`<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${voice}</voice></note>`;
const declaration=(id:string,program=1)=>`<score-part id="${id}"><part-name>${id}</part-name><midi-instrument id="I${id}"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument></score-part>`;
const part=(id:string,body:string)=>`<part id="${id}"><measure><attributes><divisions>1</divisions></attributes>${body}</measure></part>`;
const score=(body:string)=>importScoreDocument(`<score-partwise><part-list>${declaration('P')}</part-list>${part('P',body)}</score-partwise>`);
const values=(result:Awaited<ReturnType<typeof projectScoreNotes>>)=>result.notes.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity,n.releaseVelocity]);

test('written notes retain explicit unisons without physical channel allocation',async()=>{
  const source=score('<sound tempo="90"/>'+note('a','C',4)+'<backup><duration>4</duration></backup><forward><duration>1</duration></forward>'+note('b','C',1,2));
  const before=JSON.stringify(source);
  const result=await projectScoreNotes(source);
  assert.deepEqual(values(result),[[60,'0','4',80,64],[60,'1','2',80,64]]);
  assert.equal(result.end.toFraction(),'4');assert.equal(result.initialTempo,90);
  assert.equal(new Set(result.notes.map(n=>n.id)).size,2);
  assert.deepEqual((await projectXmlPlayback(source,'P',new Set())).map(n=>n.end.toFraction()),['4','2']);
  assert.equal(JSON.stringify(source),before);
});

test('note identity survives pitch edits and insertion of another logical note',async()=>{
  const source=score('<barline location="left"><repeat direction="forward"/></barline>'+note('a','C')+'<barline><repeat direction="backward"/></barline>');
  const original=await projectScoreNotes(source);
  const edited=importScoreDocument(source.xml.replace('<step>C</step>','<step>D</step>'));
  const changed=await projectScoreNotes(edited);
  assert.deepEqual(changed.notes.map(n=>n.id),original.notes.map(n=>n.id));
  assert.deepEqual(values(changed),[[62,'0','1',80,64],[62,'1','2',80,64]]);
  const added=importScoreDocument(edited.xml.replace('</attributes>','</attributes>'+note('other','G')+'<backup><duration>1</duration></backup>'));
  assert.deepEqual((await projectScoreNotes(added)).notes.filter(n=>n.pitch===62).map(n=>n.id),original.notes.map(n=>n.id));
});

test('note projection ignores shared channel programs and instrument capacity',async()=>{
  const document=importScoreDocument(`<score-partwise><part-list>${Array.from({length:17},(_,i)=>declaration('P'+i,i+1)).join('')}</part-list>${Array.from({length:17},(_,i)=>part('P'+i,note('n'+i,'C'))).join('')}</score-partwise>`);
  const result=await projectScoreNotes(document);assert.equal(result.notes.length,17);
  assert.equal((await projectXmlPlayback(document,'P0',new Set())).length,1);
  await assert.rejects(exportScoreMidi(document),/shared MIDI channel state/);
  const implicit=importScoreDocument(document.xml.replaceAll('<midi-channel>1</midi-channel>',''));
  assert.equal((await projectScoreNotes(implicit)).notes.length,17);
});

test('forward projection rejects an authored release that precedes its attack',async()=>{
  const document=score(note('a','C').replace('<note id="a">','<note id="a" release="-2">'));
  const before=JSON.stringify(document);
  await assert.rejects(projectScoreNotes(document),/invalid endpoint/);
  assert.equal(JSON.stringify(document),before);
});

test('project notes use visible part IDs and stable visit identities across placement edits',async()=>{
  const source=score(note('a','C',4)), project=projectFromLeaf(source), first=project.occurrences[0]!;
  first.sourceStart='1';first.sourceEnd='3';first.playLength='5';first.repeatFrom='1';first.at='2';
  const result=await projectScoreNotes(project);
  assert.deepEqual(values(result),[[60,'2','4',80,64],[60,'4','6',80,64],[60,'6','7',80,64]]);
  assert.equal(result.end.toFraction(),'7');assert.equal(new Set(result.notes.map(n=>n.id)).size,3);
  const visible=indexMusicXml(parseMusicXml(scoreOwnerView(project).xml)).view.parts;
  assert.ok(result.notes.every(n=>visible.some(p=>p.id===n.partId)));
  first.at='9';const moved=await projectScoreNotes(project);
  assert.deepEqual(moved.notes.map(n=>n.id),result.notes.map(n=>n.id));
  assert.deepEqual(moved.notes.map(n=>n.start.toFraction()),['9','11','13']);
});

test('selected project parts retain lane-specific visits and the complete project duration', async () => {
  const source = score(note('a', 'C', 4)), project = projectFromLeaf(source);
  const first = project.occurrences[0]!;
  Object.assign(first, {at: '2', sourceStart: '1', sourceEnd: '3', playLength: '5', repeatFrom: '1'});
  project.occurrences.push({id: 'second-lane', sourceId: first.sourceId, at: '9'});
  const full = await projectScoreNotes(project);
  const [firstPart, secondPart] = indexMusicXml(parseMusicXml(scoreOwnerView(project).xml)).view.parts;
  assert.ok(firstPart && secondPart);
  const selected = await projectScoreNotes(project, {parts: new Set([firstPart.id])});
  assert.deepEqual(values(selected), [[60, '2', '4', 80, 64], [60, '4', '6', 80, 64], [60, '6', '7', 80, 64]]);
  assert.deepEqual(selected.notes, full.notes.filter(n => n.partId === firstPart.id));
  assert.equal(selected.end.toFraction(), '13');
  assert.deepEqual(await projectScoreNotes(project, {parts: new Set([firstPart.id, secondPart.id])}), full);
});

test('recorded part selection keeps exact endpoints, tempo and the original backing', async () => {
  const bytes = Uint8Array.from(writeMidi({header: {format: 1, numTracks: 3, ticksPerBeat: 480}, tracks: [
    [{type: 'setTempo', deltaTime: 0, microsecondsPerBeat: 625000}, {type: 'endOfTrack', deltaTime: 0}],
    [{type: 'noteOn', deltaTime: 13, channel: 0, noteNumber: 60, velocity: 91},
      {type: 'noteOff', deltaTime: 311, channel: 0, noteNumber: 60, velocity: 37}, {type: 'endOfTrack', deltaTime: 0}],
    [{type: 'noteOn', deltaTime: 480, channel: 1, noteNumber: 67, velocity: 80},
      {type: 'noteOff', deltaTime: 480, channel: 1, noteNumber: 67, velocity: 64}, {type: 'endOfTrack', deltaTime: 960}],
  ]}));
  const source = (await importMidiScore(bytes, {title: 'Two recorded parts'})).document;
  const grouped = structuredClone(source), project = projectFromLeaf(source);
  for (const document of [source, grouped, project]) {
    const before = JSON.stringify(document);
    const [first, second] = indexMusicXml(parseMusicXml(scoreOwnerView(document).xml)).view.parts;
    assert.ok(first && second);
    const full = await projectScoreNotes(document);
    const selected = await projectScoreNotes(document, {parts: new Set([first.id])});
    assert.deepEqual(values(selected), [[60, '13/480', '27/40', 91, 37]]);
    assert.equal(selected.initialTempo, 96);
    assert.equal(selected.end.toFraction(), full.end.toFraction());
    assert.deepEqual(await projectScoreNotes(document, {parts: new Set([first.id, second.id])}), full);
    assert.equal(JSON.stringify(document), before);
  }
});

test('selecting notes preserves written time without extending a short source to its engraved padding', async () => {
  const bytes = Uint8Array.from(writeMidi({header: {format: 0, numTracks: 1, ticksPerBeat: 480}, tracks: [[
    {type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 87},
    {type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 35},
    {type: 'endOfTrack', deltaTime: 0},
  ]]}));
  const recorded = (await importMidiScore(bytes, {title: 'Short take'})).document;
  const blank = applyLeafScoreEdits(recorded, [
    {type: 'add-part', partId: 'P2', name: 'Written', presetId: 'treble-staff', referenceStaff: 1, referencePartId: 'P1'},
  ]).document;
  const mixed = applyLeafScoreEdits(blank, [{
    type: 'insert-event', position: {partId: 'P2', measureIndex: 0, offset: '0', voice: '1', staff: 1},
    duration: {value: 'quarter', dots: 0}, content: {kind: 'chord', notes: [{kind: 'pitched', pitch: {step: 'G', octave: 4}}]},
  }]).document;
  for (const [source, end] of [[recorded, '1'], [blank, '1'], [mixed, '4']] as const) {
    for (const document of [source, projectFromLeaf(source)]) {
      const parts = indexMusicXml(parseMusicXml(scoreOwnerView(document).xml)).view.parts;
      const full = await projectScoreNotes(document);
      assert.equal(full.end.toFraction(), end);
      assert.deepEqual(await projectScoreNotes(document, {parts: new Set(parts.map(part => part.id))}), full);
      const selected = await projectScoreNotes(document, {parts: new Set([parts[0]!.id])});
      assert.equal(selected.end.toFraction(), end);
      assert.deepEqual(values(selected), [[60, '0', '1', 87, 35]]);
    }
  }
  const xml = parseMusicXml(mixed.xml);
  const hidden = [...indexMusicXml(xml).notes.values()].find(note => note.view.partId === 'P2' && note.view.kind === 'pitched')!;
  hidden.element.setAttribute('dynamics', 'Infinity');
  const invalid = {...mixed, xml: serializeMusicXml(xml)};
  const selected = await projectScoreNotes(invalid, {parts: new Set(['P1'])});
  assert.equal(selected.end.toFraction(), '4');
  assert.deepEqual(values(selected), [[60, '0', '1', 87, 35]]);
  await assert.rejects(projectScoreNotes(invalid, {parts: new Set(['P2'])}), /requires a finite dynamic/);
});

test('late written pedal stays in the SMF clock and the note projection uses the score clock', async () => {
  const pedal = '<direction><direction-type><words>Lift</words></direction-type><offset sound="yes">2</offset><sound damper-pedal="no"/></direction>';
  const source = importScoreDocument('<score-partwise><part-list>' + declaration('P1') + declaration('P2').replace('<midi-channel>1', '<midi-channel>2') + '</part-list>' +
    part('P1', note('a', 'C', 4)) + part('P2', '<sound tempo="96"/>' + note('b', 'E', 4) + pedal) + '</score-partwise>');
  for (const document of [source, projectFromLeaf(source)]) {
    const [first, second] = indexMusicXml(parseMusicXml(scoreOwnerView(document).xml)).view.parts;
    const full = await projectScoreNotes(document);
    assert.deepEqual(await projectScoreNotes(document, {parts: new Set([first!.id, second!.id])}), full);
    for (const [partId, pitch] of [[first!.id, 60], [second!.id, 64]] as const) {
      const selected = await projectScoreNotes(document, {parts: new Set([partId])});
      assert.deepEqual(values(selected), [[pitch, '0', '4', 80, 64]]);
      assert.equal(selected.end.toFraction(), '4');
      assert.equal(selected.initialTempo, 96);
    }
    const midi = parseMidiPerformance(await exportScoreMidi(document));
    const controls = midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64));
    assert.ok(controls.some(event => event.kind === 'channel' && event.tick === 6 * midi.ticksPerQuarterNote && event.data[1] === 0));
    assert.equal(Math.max(...midi.tracks.flatMap(track => track.events.map(event => event.tick))), 6 * midi.ticksPerQuarterNote);
  }
});

test('an omitted local grace cannot fail or shorten its donor, and a later valid grace shapes the hidden release', async () => {
  const grace = (id: string, percent: number) => `<note id="${id}"><grace steal-time-previous="${percent}"/><pitch><step>A</step><octave>4</octave></pitch><type>eighth</type></note>`;
  const donor = note('donor', 'G', 4).replace('id="donor"', 'id="donor" release="3"');
  const document = (body: string) => importScoreDocument('<score-partwise><part-list>' +
    declaration('P1') + declaration('P2') + '</part-list>' + part('P1', note('lead', 'C', 4)) + part('P2', body) + '</score-partwise>');
  const rest = '<note><rest/><duration>1</duration><type>quarter</type></note>';
  const valid = document(donor + grace('tail', 25) + rest);
  const validFull = await projectScoreNotes(valid);
  assert.deepEqual(values(validFull).filter(row => row[0] === 67), [[67, '0', '6', 80, 64]]);
  assert.equal(validFull.end.toFraction(), '6');

  for (const [body, end, diagnostic] of [
    [grace('orphan', 25) + donor + grace('tail', 25) + rest, '6', /no adjacent note/],
    [donor + grace('consumes-donor', 100) + rest, '7', /without positive duration/],
  ] as const) {
    const owner = document(body);
    const isolated = await projectScoreNotes(owner, {parts: new Set(['P1'])});
    assert.equal(isolated.end.toFraction(), end);
    assert.deepEqual(values(isolated), [[60, '0', '4', 80, 64]]);
    await assert.rejects(projectScoreNotes(owner, {parts: new Set(['P2'])}), diagnostic);
  }
});

test('an invalid local grace group preserves its donor and the next group’s hidden release', async () => {
  const pitch = '<pitch><step>A</step><octave>4</octave></pitch>';
  const grace = (timing: string, dots = '', release = '') =>
    `<note${release}><grace ${timing}/>${pitch}<type>eighth</type>${dots}</note>`;
  const document = (leading: string) => importScoreDocument('<score-partwise><part-list>' +
    declaration('P1') + declaration('P2') + '</part-list>' + part('P1', note('lead', 'C', 4)) +
    part('P2', leading + note('donor', 'G', 4).replace('<note ', '<note release="3" ') +
      grace('steal-time-previous="25"') + '<note><rest/><duration>1</duration></note>') + '</score-partwise>');
  const selected = {parts: new Set(['P1'])};
  const control = await projectScoreNotes(document(''));
  assert.equal(control.end.toFraction(), '6');
  assert.deepEqual(values(control).filter(row => row[0] === 67), [[67, '0', '6', 80, 64]]);

  const unweighted = grace('', '<dot/>'.repeat(4));
  const first = grace('steal-time-following="25"', '', ' release="12"');
  for (const [leading, diagnostic] of [
    [first + unweighted, {name: 'ScoreError', code: 'invalid-edit', message: /zero to three dots/}],
    [grace('steal-time-following="bad"'), {name: 'ScoreError', code: 'unsupported-musicxml', message: /Invalid argument/}],
  ] as const) {
    const doc = document(leading);
    await assert.rejects(projectScoreNotes(doc, {parts: new Set(['P2'])}), diagnostic);
    const isolated = await projectScoreNotes(doc, selected);
    assert.equal(isolated.end.toFraction(), control.end.toFraction());
    assert.deepEqual(values(isolated), [[60, '0', '4', 80, 64]]);
  }
});

test('a grace group with shared make-time reports its weight diagnostic to every selection', async () => {
  const grace = (timing: string, dots: number) => `<note><grace ${timing}/><pitch><step>A</step><octave>4</octave></pitch><type>eighth</type>${'<dot/>'.repeat(dots)}</note>`;
  const document = (dots: number) => importScoreDocument('<score-partwise><part-list>' +
    declaration('P1') + declaration('P2') + '</part-list>' + part('P1', note('lead', 'C', 4)) +
    part('P2', grace('', dots) + grace('make-time="1"', 0) + note('donor', 'G', 4)) + '</score-partwise>');
  const selected = {parts: new Set(['P1'])};
  const control = await projectScoreNotes(document(3), selected);
  assert.equal(control.end.toFraction(), '5');
  assert.deepEqual(values(control), [[60, '1', '5', 80, 64]]);
  const invalid = document(4);
  for (const options of [selected, {parts: new Set(['P2'])}, {}]) {
    await assert.rejects(projectScoreNotes(invalid, options),
      {name: 'ScoreError', code: 'invalid-edit', message: /zero to three dots/});
  }
});

test('make-time in a hidden part shifts the selected clock and conflicting insertions remain diagnostics', async () => {
  const grace = (id: string, make: number) => `<note id="${id}"><grace make-time="${make}"/><pitch><step>A</step><octave>4</octave></pitch><type>eighth</type></note>`;
  const document = (other: string) => importScoreDocument('<score-partwise><part-list>' +
    declaration('P1') + declaration('P2') + declaration('P3') + '</part-list>' +
    part('P1', note('lead', 'C', 4)) + part('P2', grace('inserted', 1) + note('donor', 'G', 4)) +
    part('P3', other + note('another', 'E', 4)) + '</score-partwise>');
  const selected = {parts: new Set(['P1'])};
  const result = await projectScoreNotes(document(''), selected);
  assert.deepEqual(values(result), [[60, '1', '5', 80, 64]]);
  assert.equal(result.end.toFraction(), '5');
  await assert.rejects(projectScoreNotes(document(grace('conflict', 2)), selected), /conflicting make-time durations/);
});

test('hidden dynamics distinguishes staff and repeat-pass conditions when measuring the performed release', async () => {
  const repeat = (body: string) => '<barline location="left"><repeat direction="forward"/></barline>' + body +
    '<barline location="right"><repeat direction="backward" times="2"/></barline>';
  const tailored = '<attributes><staves>2</staves></attributes><sound dynamics="90"/>' +
    '<direction><direction-type><words>Silence on second pass</words></direction-type><staff>1</staff><sound dynamics="0" time-only="2"/></direction>' +
    note('first', 'G', 4).replace('id="first"', 'id="first" release="2"').replace('</voice>', '</voice><staff>1</staff>') +
    '<backup><duration>4</duration></backup>' +
    note('second', 'E', 4, 2).replace('id="second"', 'id="second" release="1"').replace('</voice>', '</voice><staff>2</staff>');
  const document = importScoreDocument('<score-partwise><part-list>' + declaration('P1') + declaration('P2') + '</part-list>' +
    part('P1', repeat(note('lead', 'C', 4))) + part('P2', repeat(tailored)) + '</score-partwise>');
  const full = await projectScoreNotes(document);
  assert.deepEqual(full.notes.filter(note => note.partId === 'P2').map(note => [note.pitch, note.start.toFraction(), note.end.toFraction()]),
    [[67, '0', '4'], [64, '0', '4'], [64, '4', '9']]);
  const selected = await projectScoreNotes(document, {parts: new Set(['P1'])});
  assert.deepEqual(selected.notes, full.notes.filter(note => note.partId === 'P1'));
  assert.equal(selected.end.toFraction(), '9');
  assert.equal(full.end.toFraction(), '9');
});

test('equivalent repeated pickups share hidden dynamics state across a long final run', async () => {
  const track = (id: string, lead: boolean) => {
    const pickup = '<measure number="1"><attributes><divisions>1</divisions></attributes>' +
      '<barline location="left"><repeat direction="forward"/></barline>' + (lead ? '' : '<sound dynamics="90"/>') +
      note(id + '-pickup', lead ? 'C' : 'D') + '<barline location="right"><repeat direction="backward" times="160"/></barline></measure>';
    const coda = Array.from({length: 160}, (_, index) => `<measure number="${index + 2}">` +
      (index === 0 ? '<attributes><divisions>4</divisions></attributes>' : '') +
      (lead ? '<note><rest/><duration>16</duration><type>whole</type></note>' :
        Array.from({length: 16}, (_, i) => note(`coda-${index}-${i}`, 'G')).join('')) + '</measure>').join('');
    return `<part id="${id}">` + pickup + coda + '</part>';
  };
  const source = importScoreDocument('<score-partwise><part-list>' + declaration('P1') + declaration('P2') + '</part-list>' +
    track('P1', true) + track('P2', false) + '</score-partwise>');
  const full = await projectScoreNotes(source);
  assert.equal(full.notes.length, 2880);
  assert.equal(full.end.toFraction(), '800');
  const selected = await projectScoreNotes(source, {parts: new Set(['P1'])});
  assert.equal(selected.end.toFraction(), '800');
  assert.equal(selected.notes.length, 160);
  assert.deepEqual(selected.notes, full.notes.filter(note => note.partId === 'P1'));
});

test('MIDI windows project note endpoints independently of pedal, opaque state and patch restoration',async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'sysEx',deltaTime:0,data:[0x7d,1,0xf7]},
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:91},
    {type:'controller',deltaTime:480,channel:0,controllerType:64,value:127},
    {type:'programChange',deltaTime:0,channel:0,programNumber:41},
    {type:'noteOff',deltaTime:1440,channel:0,noteNumber:60,velocity:37},
    {type:'endOfTrack',deltaTime:0},
  ]]}));
  const source=(await importMidiScore(bytes,{title:'Raw'})).document,project=projectFromLeaf(source);
  project.occurrences[0]!.sourceStart='2';project.occurrences[0]!.sourceEnd='3';
  assert.deepEqual(values(await projectScoreNotes(project)),[[60,'0','1',91,37]]);
  await assert.rejects(exportScoreMidi(project),/device-specific|program change/);
});

for (const [encoding,release] of [['note-on-zero',64],['note-off-zero',0],['note-off',37]] as const) test(`v1/v2/v3 projection keeps effective release velocity for ${encoding}`,async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:91},
    {type:encoding==='note-on-zero'?'noteOn':'noteOff',deltaTime:480,channel:0,noteNumber:60,velocity:encoding==='note-off'?37:0},
    {type:'endOfTrack',deltaTime:0},
  ]]}));
  const source=(await importMidiScore(bytes,{title:'Release encoding'})).document,before=JSON.stringify(source);
  for(const owner of [source,projectFromLeaf(source)]) assert.deepEqual(values(await projectScoreNotes(owner)),[[60,'0','1',91,release]]);
  const expressive={...source,xml:source.xml.replace('<note ','<note end-dynamics="50" ')};
  for(const owner of [expressive,projectFromLeaf(expressive)]) assert.deepEqual(values(await projectScoreNotes(owner)),[[60,'0','1',91,45]]);
  assert.deepEqual(await exportScoreMidi(source),bytes);
  assert.equal(JSON.stringify(source),before);
});

test('project source repetitions retain identities when another staff is added first',async()=>{
  const source=score(note('a','C')),project=projectFromLeaf(source);
  project.occurrences[0]!.at='4';
  const initial=await projectScoreNotes(project),extended=appendScoreSource(project,score(note('b','G')));
  const result=await projectScoreNotes(extended);
  assert.deepEqual(result.notes.filter(n=>n.pitch===60).map(n=>n.id),initial.notes.map(n=>n.id));
});

test('forward grace projection moves its recorded donor while captured inverse keeps the source protected',async()=>{
  const source=structuredClone((await importClipScore([{pitch:60,startTime:0.01,duration:0.99,velocity:90,releaseVelocity:40}],{title:'Donor',sourceEndBeat:4,grid:'1/16'})).document);
  const xml=parseMusicXml(source.xml),measure=childElements(child(xml.documentElement!,'part')!,'measure')[0]!,first=childElements(measure,'note').find(n=>child(n,'pitch'))!;
  const element=xml.createElement('note');element.setAttribute('id','grace');
  appendElement(element,'grace').setAttribute('make-time',String(Number(childText(child(measure,'attributes')!,'divisions'))/2));
  const pitch=appendElement(element,'pitch');appendElement(pitch,'step','D');appendElement(pitch,'octave','4');appendElement(element,'type','eighth');measure.insertBefore(element,first);
  const document=snapshotScoreDocument({...source,xml:serializeMusicXml(xml)}),before=JSON.stringify(document);
  assert.deepEqual(values(await projectScoreNotes(document)),[[62,'0','1/2',80,64],[60,'51/100','3/2',90,40]]);
  await assert.rejects(projectLinkedClip(document,source.groups[0]!.id,'P1'),/Grace timing.*linked Clip/);
  assert.equal(JSON.stringify(document),before);
  element.setAttribute('time-only','2');
  const silent=snapshotScoreDocument({...source,xml:serializeMusicXml(xml)});
  assert.equal((await projectLinkedClip(silent,source.groups[0]!.id,'P1')).length,1);
  assert.deepEqual(values(await projectScoreNotes(silent)),[[60,'1/100','1',90,40]]);
});

const phrase = Array.from({ length: 64 }, (_, i) => note('phrase-' + i, 'C')).join('');
const phrasePart = (visits: number) => part('Phrase',
  '<barline location="left"><repeat direction="forward"/></barline>' + phrase +
  '<barline><repeat direction="backward" times="' + visits + '"/></barline>'
).replace('<divisions>1</divisions>', '<divisions>16</divisions>');

test('two-part XML projects each performed note above the MIDI file capacity', async () => {
  const other = part('Solo', '<sound tempo="96"/>' + note('solo', 'G').replace('<note ', '<note dynamics="100" end-dynamics="50" '));
  const document = (visits: number) => importScoreDocument('<score-partwise><part-list>' +
    declaration('Solo') + declaration('Phrase') + '</part-list>' + other + phrasePart(visits) + '</score-partwise>');
  const small = await projectScoreNotes(document(2)), large = document(64);
  await assert.rejects(exportScoreMidi(large), /4096/);
  const result = await projectScoreNotes(large);
  assert.equal(result.notes.length, 4160);
  assert.deepEqual(result.notes.slice(0, small.notes.length), small.notes);
  assert.equal(new Set(result.notes.map(n => n.id)).size, 4160);
  assert.equal(result.end.toFraction(), '256');
  assert.equal(result.initialTempo, 96);
  const solo = result.notes.filter(n => n.partId === 'Solo');
  assert.equal(solo.length, 64);
  const last = solo.at(-1)!;
  assert.deepEqual([last.pitch, last.start.toFraction(), last.end.toFraction(), last.velocity, last.releaseVelocity], [67, '252', '253', 90, 45]);
  assert.equal(result.notes.filter(n => n.partId === 'Phrase').at(-1)!.start.toFraction(), '4095/16');

  const cropped = projectFromLeaf(large);
  Object.assign(cropped.occurrences[0]!, { sourceStart: '0', sourceEnd: '4' });
  const firstVisit = await projectScoreNotes(cropped);
  assert.equal(firstVisit.notes.length, 65);
  assert.deepEqual(values(firstVisit), values(small).slice(0, 65));
  await assert.rejects(exportScoreMidi(cropped), /4096/);
});

test('mixed XML and captured notes share exact timing and source identities above the MIDI file capacity', async () => {
  const clip = structuredClone((await importClipScore([
    { pitch: 69, startTime: 0.25, duration: 0.5, velocity: 91, releaseVelocity: 37 },
  ], { title: 'Solo', sourceEndBeat: 4, tempo: 96 })).document);
  const document = (visits: number) => ({ ...clip, xml: clip.xml
    .replace('</part-list>', declaration('Phrase') + '</part-list>')
    .replace('</score-partwise>', phrasePart(visits) + '</score-partwise>') });
  const small = await projectScoreNotes(document(2)), large = document(64);
  await assert.rejects(exportScoreMidi(large), /4096/);
  const result = await projectScoreNotes(large);
  assert.equal(result.notes.length, 4160);
  assert.deepEqual(result.notes.slice(0, small.notes.length), small.notes);
  assert.equal(new Set(result.notes.map(n => n.id)).size, 4160);
  assert.equal(result.end.toFraction(), '256');
  assert.equal(result.initialTempo, 96);
  const solo = result.notes.filter(n => n.partId === 'P1');
  assert.equal(solo.length, 64);
  const last = solo.at(-1)!;
  assert.deepEqual([last.pitch, last.start.toFraction(), last.end.toFraction(), last.velocity, last.releaseVelocity], [69, '1009/4', '1011/4', 91, 37]);
});

test('repeated project placements retain performed identities above the MIDI file capacity', async () => {
  const source = score('<sound tempo="96"/>' + phrase + note('solo', 'G').replace('<note ', '<note dynamics="100" end-dynamics="50" '));
  const project = projectFromLeaf(source), occurrence = project.occurrences[0]!;
  Object.assign(occurrence, { sourceStart: '0', sourceEnd: '65', repeatFrom: '0', playLength: '130' });
  const small = await projectScoreNotes(project);
  occurrence.playLength = '4160';
  await assert.rejects(exportScoreMidi(project), /4096/);
  const result = await projectScoreNotes(project);
  assert.equal(result.notes.length, 4160);
  assert.deepEqual(result.notes.slice(0, small.notes.length), small.notes);
  assert.equal(new Set(result.notes.map(n => n.id)).size, 4160);
  assert.equal(result.end.toFraction(), '4160');
  assert.equal(result.initialTempo, 96);
  const last = result.notes.at(-1)!;
  assert.deepEqual([last.partId, last.pitch, last.start.toFraction(), last.end.toFraction(), last.velocity, last.releaseVelocity],
    [small.notes[0]!.partId, 67, '4159', '4160', 90, 45]);
});

test('notes-only projection keeps the playback duration budget and services cancellation', async () => {
  const document = score(note('long', 'C', 100001));
  await assert.rejects(projectScoreNotes(document), /100000/);
  const cancel = new AbortController();
  const pending = projectScoreNotes(score(phrase), { signal: cancel.signal });
  setImmediate(() => cancel.abort());
  await assert.rejects(pending, { name: 'AbortError' });
});

test('fallback tempo and placement share one bounded active source cache', async () => {
  const repeated = (tempo: string) => importScoreDocument('<score-partwise><part-list>' + declaration('Phrase') +
    '</part-list>' + phrasePart(784).replace('</attributes>', '</attributes>' + tempo) + '</score-partwise>');
  const active = projectFromLeaf(repeated('<sound tempo="96"/>'));
  Object.assign(active.occurrences[0]!, { sourceStart: '0', sourceEnd: '1/16' });
  const one = await projectScoreNotes(active);
  assert.equal(one.notes.length, 1);
  assert.equal(one.initialTempo, 96);

  const gated = projectFromLeaf(repeated('<sound tempo="96" time-only="999"/>'));
  const first = gated.occurrences[0]!;
  Object.assign(first, { sourceStart: '0', sourceEnd: '1/16' });
  const next = { ...gated.sources[0]!, id: 'second' };
  const invalid = { ...projectFromLeaf(score('<sound tempo="-1"/>' + note('last', 'C'))).sources[0]!, id: 'third' };
  gated.sources.push(next, invalid);
  gated.occurrences.push({ ...first, id: 'o_second', sourceId: next.id }, { ...first, id: 'o_third', sourceId: invalid.id });
  await assert.rejects(projectScoreNotes(gated), /Expanded score exceeds the MIDI event processing budget/);
});

test('identical and contiguous windows share a crop while separate scans consume playback work', async () => {
  const source = importScoreDocument('<score-partwise><part-list>' + declaration('Phrase') + '</part-list>' + phrasePart(65) + '</score-partwise>');
  const project = projectFromLeaf(source), first = project.occurrences[0]!;
  Object.assign(first, { sourceStart: '0', sourceEnd: '1/16', repeatFrom: '0', playLength: '4' });
  const repeated = await projectScoreNotes(project);
  assert.equal(repeated.notes.length, 64);
  assert.equal(new Set(repeated.notes.map(n => n.id)).size, 64);
  assert.deepEqual(repeated.notes.map(n => [n.start.mul(16).valueOf(), n.end.mul(16).valueOf()]),
    Array.from({ length: 64 }, (_, i) => [i, i + 1]));

  const window = { id: first.id, sourceId: first.sourceId, sourceStart: '0', sourceEnd: '4' };
  const split = await arrangeScore({ ...project, occurrences: [window] }, Array.from({ length: 63 }, (_, i) => ({
    type: 'split-occurrence' as const, occurrenceId: first.id, at: (63 - i) + '/16',
  })));
  const contiguous = await projectScoreNotes(split);
  assert.deepEqual(contiguous.notes.map(n => [n.start.mul(16).valueOf(), n.end.mul(16).valueOf()]),
    Array.from({ length: 64 }, (_, i) => [i, i + 1]));
  project.occurrences = Array.from({ length: 64 }, (_, i) => ({
    id: 'crop_' + i, sourceId: first.sourceId, laneId: first.id, at: i + '/16', sourceStart: i + '/16', sourceEnd: (i + 1) + '/16',
  }));
  await assert.rejects(projectScoreNotes(project), /Playback state resolution exceeds the 400000-step MIDI processing budget/);
});

test('an in-flight source window scan yields for host cancellation', async () => {
  const source = score(phrase);
  const performance = await projectScorePerformance(source, {}, 'notes');
  const start = performance.tracks.flatMap(track => track.notes)[0]!.on.at;
  const cancel = new AbortController();
  const crop = createPlaybackWindowProjector(true, cancel.signal);
  setImmediate(() => cancel.abort());
  await assert.rejects(crop(performance.tracks, start, performance.end, 'phrase'), { name: 'AbortError' });
});

const localExpressionScore = (other: string, lead = note('lead', 'C', 4)) =>
  importScoreDocument('<score-partwise><part-list>' + declaration('P1') + declaration('P2') + '</part-list>' +
    part('P1', lead) + part('P2', other) + '</score-partwise>');

test('a hidden local expression retains its usable timing and subsequent audible releases', async () => {
  const hidden = (attrs: string) => note('other', 'G', 4).replace('id="other"', attrs);
  const rest = '<note time-only="invalid"><rest measure="yes"/><duration>4</duration></note>';
  for (const [body, end, diagnostic] of [
    [hidden('attack="invalid" release="3"'), '7', /Invalid argument/],
    [hidden('attack="1" release="invalid"'), '4', /Invalid argument/],
    ['<sound dynamics="0"/><sound dynamics="invalid"/>' + hidden('release="3"'), '4', /finite dynamic/],
    ['<sound dynamics="0"/>' + hidden('dynamics="invalid" release="3"'), '4', /finite dynamic/],
    ['<sound dynamics="invalid"/><sound dynamics="95"/>' + hidden('release="3"'), '7', /finite dynamic/],
    ['<sound dynamics="0" time-only="invalid"/>' + hidden('release="3"'), '7', /finite repeat pass/],
    [hidden('time-only="invalid" release="3"'), '4', /finite repeat pass/],
    [rest, '4', /finite repeat pass/],
  ] as const) {
    const document = localExpressionScore(body);
    const selected = await projectScoreNotes(document, {parts: new Set(['P1'])});
    assert.equal(selected.end.toFraction(), end, body);
    assert.deepEqual(values(selected), [[60, '0', '4', 80, 64]]);
    for (const parts of [new Set(['P2']), new Set(['P1', 'P2'])]) {
      await assert.rejects(projectScoreNotes(document, {parts}), diagnostic, body);
    }
  }
});

test('repeat conditions remain strict for a global instruction and numeric Fine uses its own final event', async () => {
  const rest = '<note time-only="invalid"><rest/><duration>4</duration></note>';
  const validFine = localExpressionScore(rest, note('lead', 'C', 4) + '<sound fine="6"/>');
  const selected = await projectScoreNotes(validFine, {parts: new Set(['P1'])});
  assert.equal(selected.end.toFraction(), '6');
  assert.deepEqual(values(selected), [[60, '0', '6', 80, 64]]);
  for (const body of [
    '<sound tempo="96" time-only="invalid"/>' + note('other', 'G', 4),
    '<sound segno="A" time-only="invalid"/>' + note('other', 'G', 4),
    '<note time-only="invalid"><grace make-time="1"/><pitch><step>G</step><octave>4</octave></pitch><type>eighth</type></note>' + note('other', 'G', 4),
    rest + '<sound fine="6"/>',
  ]) {
    for (const parts of [new Set(['P1']), new Set(['P2'])]) {
      await assert.rejects(projectScoreNotes(localExpressionScore(body), {parts}), /finite repeat pass/, body);
    }
  }
});

test('a hidden recorded note uses the same repeat condition as its written occurrence', async () => {
  const input = Uint8Array.from(writeMidi({header: {format: 1, numTracks: 2, ticksPerBeat: 480},
    tracks: [60, 67].map((noteNumber, channel) => [
      {type: 'noteOn', deltaTime: 13, channel, noteNumber, velocity: 90},
      {type: 'noteOff', deltaTime: 311, channel, noteNumber, velocity: 35},
      {type: 'endOfTrack', deltaTime: 0},
    ])}));
  const owner = (await importMidiScore(input, {title: 'Two sources'})).document;
  const xml = parseMusicXml(owner.xml);
  const hidden = [...indexMusicXml(xml).notes.values()].find(n => n.view.midiPitch === 67)!;
  const firstPart = indexMusicXml(xml).view.parts[0]!.id;
  hidden.element.setAttribute('time-only', '2');
  const options = {parts: new Set([firstPart])};
  const control = await projectScoreNotes({...owner, xml: serializeMusicXml(xml)}, options);
  hidden.element.setAttribute('time-only', 'invalid');
  const document = {...owner, xml: serializeMusicXml(xml)};
  const selected = await projectScoreNotes(document, options);
  assert.deepEqual(values(selected), [[60, '13/480', '27/40', 90, 35]]);
  assert.equal(selected.end.toFraction(), control.end.toFraction());
  await assert.rejects(projectScoreNotes(document, {parts: new Set([hidden.view.partId])}), /finite repeat pass/);
});

test('a retained tempo source reads the visits of shared insertions independently of its hidden notes', async () => {
  const project = projectFromLeaf(score(note('placeholder', 'C', 4)));
  project.sources.push({id: 'visible', document: structuredClone(score(note('lead', 'C', 4)))});
  project.occurrences = [{id: 'take', sourceId: 'visible'}];
  const grace = '<note><grace make-time="1"/><pitch><step>A</step><octave>4</octave></pitch><type>eighth</type></note>';
  const authority = (insertion: string) => structuredClone(localExpressionScore(
    note('hidden', 'G', 4).replace('id="hidden"', 'time-only="invalid"'),
    '<sound tempo="96"/>' + insertion + note('donor', 'E', 4)));
  project.sources[0]!.document = authority(grace);
  const selected = await projectScoreNotes(project);
  assert.equal(selected.initialTempo, 96);
  assert.deepEqual(values(selected), [[60, '0', '4', 80, 64]]);
  project.sources[0]!.document = authority(grace.replace('<note>', '<note time-only="invalid">'));
  await assert.rejects(projectScoreNotes(project), /finite repeat pass/);
});


test('same-tick key pressure uses the SMF order on the note track without changing published values or duration',async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:96},tracks:[[
    {deltaTime:0,type:'noteAftertouch',channel:0,noteNumber:61,amount:80},
    {deltaTime:0,type:'noteOn',channel:0,noteNumber:60,velocity:84},
    {deltaTime:0,type:'noteAftertouch',channel:0,noteNumber:62,amount:80},
    {deltaTime:96,type:'noteAftertouch',channel:0,noteNumber:63,amount:80},
    {deltaTime:0,type:'noteOff',channel:0,noteNumber:60,velocity:31},
    {deltaTime:0,type:'noteAftertouch',channel:0,noteNumber:64,amount:80},
    {deltaTime:96,type:'endOfTrack'}]]}));
  const {document}=await importMidiScore(bytes,{title:'Key pressure'}),origins=new Map<string,PerformanceOrigin>();
  const plain=await projectScoreNotes(document),observed=await projectScoreNotes(document,{origins});
  assert.deepEqual(observed,plain);
  assert.deepEqual(origins.get(observed.notes[0]!.id)?.pressureKeys,[62,63]);
});
