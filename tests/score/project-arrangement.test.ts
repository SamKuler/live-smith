import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { writeMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureTimeline, measureKey } from '../../src/score/measure-timeline.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { importMidiScore } from '../../src/score/midi.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, scoreOwnerView } from '../../src/score/project.js';
import { parseMusicXml } from '../../src/score/xml.js';

function phrase(meter: number, step: string, tempo?: number) {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>${step}</part-name></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>${meter}</beats><beat-type>4</beat-type></time></attributes>${tempo ? '<sound tempo="' + tempo + '"/>' : ''}<forward><duration>${meter}</duration></forward></measure>
    <measure number="2"><note id="head"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>${meter > 1 ? '<forward><duration>' + (meter - 1) + '</duration></forward>' : ''}</measure></part></score-partwise>`);
}

function written(xml: string) {
  const index = indexMusicXml(parseMusicXml(xml)), clock = measureTimeline(index);
  return index.view.notes.filter(note => note.kind === 'pitched').map(note => {
    const measure = clock.measureMap.get(measureKey(note.partId, note.measureIndex))!;
    return { id: note.id, part: note.partId, measure: note.measureIndex, pitch: note.midiPitch, at: clock.at(measure, new Fraction(note.at)).toFraction() };
  });
}

test('arranged repeats share a staff and source but retain independent placement, editable coordinates and source ownership', async () => {
  const project = appendScoreSource(phrase(4, 'C'), phrase(3, 'G', 80)), occurrence = project.occurrences[1]!;
  const editor = await createScoreOwnerEditor(project);
  assert.deepEqual(written(editor.documentView().xml).map(n => n.at), ['4','3']);
  await editor.apply([{ type: 'move-occurrence', occurrenceId: occurrence.id, at: '5/2' },
    { type: 'place-occurrence', sourceId: occurrence.sourceId, laneId: occurrence.id, at: '10' }], 0);
  const placed = editor.snapshot();
  if (placed.version !== 3) assert.fail();
  const heads = written(editor.documentView().xml), copy = heads[2]!;
  assert.deepEqual(heads.map(n => n.at), ['4','11/2','13']);
  assert.equal(heads[1]!.part, copy.part); assert.notEqual(heads[1]!.id, copy.id);
  const midi = parseMidiPerformance(await exportScoreMidi(placed));
  assert.deepEqual(performanceNotes(midi).map(n => [n.pitch, n.startTick / midi.ticksPerQuarterNote]), [[60,4],[67,5.5],[67,13]]);
  assert.equal(midi.tracks.filter(t => t.events.some(e => e.kind === 'channel' && (e.status >> 4) === 9)).length, 2);
  assert.deepEqual(midi.tracks.flatMap(t => t.events.flatMap(e => e.kind === 'meta' && [0x51,0x58].includes(e.metaType) ? [[e.tick,e.metaType,e.dataBase64]] : [])), [[0,0x58,'BAIYCA=='],[0,0x51,'C3Gw']]);
  const reimported = importPortableScore(importScoreDocument(exportScoreOwnerXml(placed)));
  assert.equal(reimported.version, 3); assert.deepEqual(written(scoreOwnerView(reimported).xml), heads);
  await assert.rejects(editor.apply([{ type: 'move-occurrence', occurrenceId: placed.occurrences[2]!.id, at: '6' }], 1), /overlap/);
  const insertion = (measureIndex: number) => ({ type: 'insert-event' as const, position: { partId: copy.part, measureIndex, offset: '1', voice: '1', staff: 1 },
    content: { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'E' as const, octave: 4 } }] }, duration: { value: 'quarter' as const, dots: 0 } });
  await assert.rejects(editor.apply([insertion(0)], 1), /within the score occurrence/);
  const edit = await editor.apply([insertion(copy.measure)], 1);
  assert.equal(edit.cursor?.measureIndex, copy.measure);
  const inserted = written(editor.documentView().xml).filter(n => n.pitch === 64);
  assert.deepEqual(inserted.map(n => n.at), ['13/2','14']);
  assert.deepEqual(edit.selection, [inserted[1]!.id]);
  await editor.undo(2); await editor.apply([{ type: 'remove-occurrence', occurrenceId: occurrence.id }], 3);
  assert.deepEqual(written(editor.documentView().xml).map(n => [n.part,n.at]), [[heads[0]!.part,'4'],[copy.part,'13']]);
  await editor.undo(4); assert.deepEqual(written(editor.documentView().xml), heads);
});

test('unplaced sources supply conductor maps without imposing note export limits or extending the final track', async () => {
  const base = phrase(4,'C');
  const microtonal = importScoreDocument(base.xml.replace('<step>C</step>', '<step>C</step><alter>0.5</alter>').replace('<note id="head">','<sound tempo="90"/><note id="head">'));
  const project = appendScoreSource(microtonal, phrase(1,'G')), editor = await createScoreOwnerEditor(project);
  await editor.apply([{ type: 'remove-occurrence', occurrenceId: project.occurrences[0]!.id }], 0);
  const midi = parseMidiPerformance(await exportScoreMidi(editor.snapshot()));
  assert.deepEqual(performanceNotes(midi).map(n => n.pitch),[67]);
  assert.equal(Math.max(...midi.tracks.map(t => t.events.at(-1)!.tick))/midi.ticksPerQuarterNote,2);
  assert.ok(!midi.tracks.some(t=>t.events.some(e=>e.kind==='meta'&&e.metaType===0x51)));
});

test('a repeated raw take preserves expressive endpoints and releases old pedal state before its next entry', async () => {
  const raw = Uint8Array.from(writeMidi({ header: { format: 0, ticksPerBeat: 480, numTracks: 1 }, tracks: [[
    {type:'noteOn',channel:5,deltaTime:17,noteNumber:77,velocity:83},
    {type:'noteOff',channel:5,deltaTime:462,noteNumber:77,velocity:27},
    {type:'controller',channel:5,deltaTime:121,controllerType:64,value:127},
    {type:'endOfTrack',deltaTime:101},
  ]] }));
  const take = await importMidiScore(raw,{title:'Take',grid:'1/16'});
  const project = appendScoreSource(phrase(4,'C'),take.document), item = project.occurrences[1]!, editor = await createScoreOwnerEditor(project);
  await editor.apply([{type:'move-occurrence',occurrenceId:item.id,at:'5/2'},{type:'place-occurrence',sourceId:item.sourceId,at:'10',laneId:item.id}],0);
  const midi = parseMidiPerformance(await exportScoreMidi(editor.snapshot()));
  const track = midi.tracks.find(t=>t.events.some(e=>e.kind==='channel' && e.status===0x95))!;
  const ticks = (tick:number) => new Fraction(tick,midi.ticksPerQuarterNote).mul(480).valueOf();
  assert.deepEqual(track.events.filter(e=>e.kind==='channel').map(e=>[ticks(e.tick), e.kind==='channel' && e.data]),[
    [1217,[77,83]],[1679,[77,27]],[1800,[64,127]],[1901,[64,0]],[4817,[77,83]],[5279,[77,27]],[5400,[64,127]]]);
  assert.equal(ticks(track.events.at(-1)!.tick), 5501);
});

test('the tempo authority stays at project zero when its own occurrence moves, and conflicting source tempos report the project beat', async () => {
  const project = appendScoreSource(phrase(4,'C'), phrase(3,'G',80)), editor = await createScoreOwnerEditor(project);
  await editor.apply([{type:'move-occurrence',occurrenceId:project.occurrences[1]!.id,at:'7/2'}],0);
  const performance = parseMidiPerformance(await exportScoreMidi(editor.snapshot()));
  assert.deepEqual(performance.tracks.flatMap(t=>t.events.filter(e=>e.kind==='meta'&&e.metaType===0x51).map(e=>e.tick)), [0]);
  const conflict = appendScoreSource(editor.snapshot(), phrase(4,'E',90));
  await assert.rejects(exportScoreMidi(conflict), /tempo differs from the project at beat 0/);
});

test('source-local controlling measures, zero-time grace measures and the shorter staff gap keep their written positions', async () => {
  const grace = (step: string) => `<note><grace/><pitch><step>${step}</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>`;
  const note = (step: string, duration: number) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice></note>`;
  const multi = importScoreDocument(`<score-partwise><part-list><score-part id="U"><part-name>Upper</part-name></score-part><score-part id="L"><part-name>Lower</part-name></score-part></part-list>
  <part id="U"><measure number="1">${grace('D')}</measure><measure number="1b" non-controlling="yes">${grace('E')}</measure><measure number="1c" non-controlling="yes">${note('F',1)}</measure><measure number="2">${note('G',1)}</measure></part>
  <part id="L"><measure number="1">${note('A',4)}</measure><measure number="2">${note('B',1)}</measure></part></score-partwise>`);
  const project = appendScoreSource(phrase(3,'C'), multi), editor = await createScoreOwnerEditor(project);
  await editor.apply([{type:'move-occurrence',occurrenceId:project.occurrences[1]!.id,at:'5/2'}],0);
  const view = editor.documentView();
  assert.deepEqual(written(view.xml).map(head=>[head.pitch,head.at]),[[60,'3'],[62,'5/2'],[64,'5/2'],[65,'5/2'],[67,'13/2'],[69,'5/2'],[71,'13/2']]);
  const { prepareScoreEngraving } = await import('../../src/ui/client/score/binding.js');
  const engraving = prepareScoreEngraving(view.xml), graceColumns = engraving.index.notes.filter(n=>n.grace).map(n=>engraving.measureColumns.get(measureKey(n.partId,n.measureIndex))!.left);
  assert.deepEqual(graceColumns,[1,2]);
});

test('moving the original past a shared-staff repeat preserves source order, instrument references and initial transposition', async () => {
  const original = phrase(3,'G').xml.replace('<part-name>G</part-name>','<part-name>G</part-name><score-instrument id="tone"><instrument-name>Strings</instrument-name></score-instrument>')
    .replace('<voice>1</voice>','<instrument id="tone"/><voice>1</voice>').replace('</measure></part>', '<attributes><transpose><chromatic>12</chromatic></transpose><clef><sign>F</sign><line>4</line></clef></attributes></measure></part>');
  const project = appendScoreSource(phrase(4,'C'),importScoreDocument(original)), editor = await createScoreOwnerEditor(project), item = project.occurrences[1]!;
  const outside = await editor.apply([{type:'move-occurrence',occurrenceId:item.id,at:'20'}, {type:'place-occurrence',sourceId:item.sourceId,laneId:item.id,at:'1'}],0);
  const xml = parseMusicXml(editor.documentView().xml), index = indexMusicXml(xml);
  const notes = [...index.notes.values()].filter(n=>n.view.midiPitch===67);
  assert.deepEqual(notes.map(n=>n.transpose),[0,0]); assert.equal(notes[0]!.view.partId,notes[1]!.view.partId);
  assert.deepEqual(written(editor.documentView().xml).map(n=>n.at),['4','4','23']);
  const declaration = xml.getElementsByTagName('score-instrument')[0]!.getAttribute('id');
  assert.deepEqual(Array.from(xml.getElementsByTagName('instrument')).map(e=>e.getAttribute('id')),[declaration,declaration]);
  assert.equal(importPortableScore(importScoreDocument(exportScoreOwnerXml(outside.document))).version,3);
});

test('legacy V3 exports with independent meters and external pitched edits reopen with the original source documents', async () => {
  const { projectNotation } = await import('../../src/score/project-notation.js');
  const { child, serializeMusicXml } = await import('../../src/score/xml.js');
  const project = appendScoreSource(phrase(4,'C'), phrase(3,'G'));
  const { writeScoreField } = await import('../../src/score/layout-xml.js');
  const { SCORE_PROJECT_FIELD } = await import('../../src/score/xml.js');
  const legacy = parseMusicXml(projectNotation(project,'stable',true).view.xml);
  writeScoreField(legacy.documentElement!,SCORE_PROJECT_FIELD,JSON.stringify(project));
  assert.equal(importPortableScore(importScoreDocument(serializeMusicXml(legacy))).version,3);
  const note = legacy.getElementsByTagName('note')[1]!;
  child(child(note,'pitch')!,'step')!.textContent = 'A';
  const changed = importPortableScore(importScoreDocument(serializeMusicXml(legacy)));
  if(changed.version !== 3) assert.fail();
  assert.deepEqual(written(scoreOwnerView(changed).xml).map(n=>[n.pitch,n.at]),[[60,'4'],[69,'3']]);
});

test('independent implicit unisons reserve distinct available channels around fixed MIDI hardware routes', async () => {
  const project = appendScoreSource(phrase(4,'C'), phrase(4,'C'));
  const events = [{type:'noteOn' as const,channel:0,deltaTime:1920,noteNumber:60,velocity:72},
    {type:'noteOff' as const,channel:0,deltaTime:480,noteNumber:60,velocity:44},{type:'endOfTrack' as const,deltaTime:0}];
  const fixed = await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:480,numTracks:1},tracks:[events]})),{title:'Hardware'});
  const notes = performanceNotes(parseMidiPerformance(await exportScoreMidi(appendScoreSource(project,fixed.document))));
  assert.deepEqual(notes.map(n=>[n.pitch,n.port,n.channel,n.velocity]).sort((a,b)=>a[2]!-b[2]!),[[60,0,1,72],[60,0,2,80],[60,0,3,80]]);
});

test('independent explicit volumes that disagree during two sounding notes fail at their real project beat', async () => {
  async function take(pitch: number, delay: number, volume: number) {
    const bytes = Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:480,numTracks:1},tracks:[[
      {type:'controller',deltaTime:delay,channel:2,controllerType:7,value:volume},
      {type:'noteOn',deltaTime:0,channel:2,noteNumber:pitch,velocity:80},{type:'noteOff',deltaTime:1920,channel:2,noteNumber:pitch,velocity:64},{type:'endOfTrack',deltaTime:0},
    ]]}));
    return (await importMidiScore(bytes,{title:'Take'})).document;
  }
  await assert.rejects(exportScoreMidi(appendScoreSource(await take(60,0,32),await take(65,480,96))), /different values at beat 1/);
});

test('common-meter rest spans expose full barlines across silent staves without introducing editable rests', async () => {
  const project = appendScoreSource(phrase(4,'C'),phrase(4,'G')), item = project.occurrences[1]!;
  const editor = await createScoreOwnerEditor(project);
  await editor.apply([{type:'move-occurrence',occurrenceId:item.id,at:'4'},{type:'place-occurrence',sourceId:item.sourceId,at:'18',laneId:item.id}],0);
  const index = indexMusicXml(parseMusicXml(editor.documentView().xml)), clock = measureTimeline(index);
  assert.equal(index.view.notes.length,3);
  const first = index.view.parts[0]!.id;
  assert.deepEqual(index.measures.filter(m=>m.partId===first).map(m=>clock.start(m).toFraction()),['0','4','8','12','16','20','24']);
  const second = index.measures.filter(m=>m.partId!==first);
  assert.ok(second.some(m=>clock.start(m).equals(16) && m.span.equals(2)));
  assert.equal(second.find(m=>clock.start(m).equals(18))!.element.getElementsByTagName('time')[0]!.getAttribute('print-object'),'no');
});

test('a notation-only silent occurrence owns its full rests through the project MIDI end marker', async () => {
  const rest = importScoreDocument(phrase(4,'G').xml.replace(/<pitch>.*?<\/pitch>/,'<rest/>'));
  const project=appendScoreSource(phrase(4,'C'),rest), editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'move-occurrence',occurrenceId:project.occurrences[1]!.id,at:'12'}],0);
  const performance=parseMidiPerformance(await exportScoreMidi(editor.snapshot()));
  assert.equal(Math.max(...performance.tracks.map(t=>t.events.at(-1)!.tick))/performance.ticksPerQuarterNote,20);
  assert.deepEqual(performanceNotes(performance).map(n=>n.pitch),[60]);
});

test('a short MIDI take can repeat after its true endpoint while its source view keeps the full projected bar', async () => {
  const raw = Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:480,numTracks:1},tracks:[[
    {type:'noteOn',deltaTime:0,channel:2,noteNumber:60,velocity:80},{type:'noteOff',deltaTime:480,channel:2,noteNumber:60,velocity:64},{type:'endOfTrack',deltaTime:0},
  ]]}));
  const take=(await importMidiScore(raw,{title:'One beat'})).document, project=appendScoreSource(phrase(4,'G'),take), editor=await createScoreOwnerEditor(project);
  const item=project.occurrences[1]!;
  assert.equal(measureTimeline(indexMusicXml(parseMusicXml(editor.documentView(item.sourceId).xml))).scoreEnd.toFraction(),'4');
  await editor.apply([{type:'place-occurrence',sourceId:item.sourceId,laneId:item.id,at:'2'}],0);
  assert.deepEqual(written(editor.documentView().xml).filter(n=>n.pitch===60).map(n=>n.at),['0','2']);
  const midi=parseMidiPerformance(await exportScoreMidi(editor.snapshot()));
  assert.deepEqual(performanceNotes(midi).filter(n=>n.pitch===60).map(n=>[n.startTick/midi.ticksPerQuarterNote,n.endTick/midi.ticksPerQuarterNote]),[[0,1],[2,3]]);
  const imported=importPortableScore(importScoreDocument(exportScoreOwnerXml(editor.snapshot())));
  assert.equal(imported.version,3);
  // A written rest added after the take is part of the new score.
  const real=project.sources[1]!;
  real.document={...real.document,xml:real.document.xml.replace('</measure>','<backup><duration>48</duration></backup><note id="authored-rest"><rest/><duration>48</duration><voice>2</voice></note></measure>')};
  const explicit=await createScoreOwnerEditor(project);
  const sounded = parseMidiPerformance(await exportScoreMidi(explicit.snapshot()));
  const takeTrack = sounded.tracks.find(track=>track.events.some(e=>e.kind==='channel'&&e.status===0x92))!;
  assert.equal(takeTrack.events.at(-1)!.tick/sounded.ticksPerQuarterNote,4);
  await assert.rejects(explicit.apply([{type:'place-occurrence',sourceId:item.sourceId,laneId:item.id,at:'2'}],0),/overlap/);
});

for (const controller of [64,66]) test(`held notes retain physical controller ${controller} state after their key release`, async () => {
  const on=(pitch:number,deltaTime:number)=>({type:'noteOn' as const,channel:2,deltaTime,noteNumber:pitch,velocity:80});
  const off=(pitch:number,deltaTime:number)=>({type:'noteOff' as const,channel:2,deltaTime,noteNumber:pitch,velocity:64});
  const pedal=(value:number,deltaTime:number)=>({type:'controller' as const,channel:2,deltaTime,controllerType:controller,value});
  const take=async(events:import('midi-file').MidiEvent[])=>(await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:480,numTracks:1},tracks:[events]})),{title:'Pedal'})).document;
  const held=await take([on(60,0),pedal(127,0),off(60,480),pedal(0,1440),{type:'endOfTrack',deltaTime:0}]);
  const other=await take([on(63,960),off(63,480),{type:'endOfTrack',deltaTime:480}]);
  await assert.rejects(exportScoreMidi(appendScoreSource(held,other)),/different values at beat 2/);
});

test('standard written playback and owner MIDI re-enter with the source dynamics, instrument and pedal', async () => {
  const take=importScoreDocument(phrase(4,'C').xml.replace('</part-name>','</part-name><score-instrument id="I"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="I"><midi-channel>3</midi-channel><midi-program>3</midi-program></midi-instrument>').replace('</measure></part>','<sound dynamics="20" damper-pedal="yes"><midi-instrument id="I"><midi-program>42</midi-program></midi-instrument></sound></measure></part>'));
  const project=appendScoreSource(phrase(4,'G'),take), editor=await createScoreOwnerEditor(project), item=project.occurrences[1]!;
  await editor.apply([{type:'place-occurrence',sourceId:item.sourceId,laneId:item.id,at:'10'}],0);
  const snapshots=[];
  for(const score of [editor.snapshot(),importScoreDocument(editor.documentView().xml)]) {
    const midi=parseMidiPerformance(await exportScoreMidi(score));
    const channel=midi.tracks.flatMap(track=>track.events.filter(e=>e.kind==='channel'&&(e.status&15)===2)).map(e=>e.kind==='channel'&&[e.tick/midi.ticksPerQuarterNote,e.status,e.data]);
    assert.deepEqual(performanceNotes(midi).filter(n=>n.pitch===60).map(n=>n.velocity),[80,80]);
    snapshots.push(channel);
  }
  assert.deepEqual(snapshots[0],snapshots[1]);
});

test('a retained conductor uses the same simultaneous tempo conflict diagnosis as a placed source', async () => {
  const part=phrase(4,'C',90).xml, declaration=part.match(/<score-part id="P">[\s\S]*?<\/score-part>/)![0], voice=part.match(/<part id="P">[\s\S]*?<\/part>/)![0];
  const poly=importScoreDocument(part.replace(declaration,declaration+declaration.replace('id="P"','id="P2"')).replace(voice,voice+voice.replace(/ id="([^"]+)"/gu,' id="copy-$1"').replace('id="copy-P"','id="P2"').replace('tempo="90"','tempo="60"')));
  const project=appendScoreSource(poly,phrase(4,'E')), editor=await createScoreOwnerEditor(project);
  await assert.rejects(exportScoreMidi(editor.snapshot()),/conflicting simultaneous tempo/);
  await editor.apply([{type:'remove-occurrence',occurrenceId:project.occurrences[0]!.id}],0);
  await assert.rejects(exportScoreMidi(editor.snapshot()),/conflicting simultaneous tempo/);
});
