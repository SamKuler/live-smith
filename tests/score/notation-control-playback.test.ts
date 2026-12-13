import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreDocument } from '../../src/score/document.js';
import { NOTATION_CONTROL_PPQ, type ScoreControlTrack, type ScoreMidiControl } from '../../src/score/midi-control-types.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';
import { routedPitchedXml } from './support/pitched-instrument-input.js';

const note = (step: string, instrument = '') =>
  `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration>${instrument}</note>`;
const part = (id: string, music: string) => `<part id="${id}"><measure number="1">
  <attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>${music}</measure></part>`;
const declaration = (id: string, instruments = '') => `<score-part id="${id}"><part-name>${id}</part-name>${instruments}</score-part>`;
const score = (list: string, music: string) =>
  importScoreDocument(`<score-partwise><part-list>${list}</part-list>${music}</score-partwise>`);
const cc = (controller: number, value: number): ScoreMidiControl => ({ kind:'cc', controller, value });
const bend = (value: number): ScoreMidiControl => ({ kind:'pitch-bend', value });
const program = (value: number): ScoreMidiControl => ({ kind:'program-change', value });
const track = (partId: string, channel: number, ...points: [number, ScoreMidiControl][]): ScoreControlTrack =>
  ({ partId, events: points.map(([tick,control], i) => ({eventId:partId + i, tick,channel,control})) });

async function sends(owner: ScoreOwnerDocument, layoutId?: string, releases = false) {
  const midi = parseMidi(await exportScoreMidi(owner,layoutId ? {layoutId} : {}));
  return midi.tracks.flatMap(events => {
    let tick = 0, port = 0;
    return events.flatMap<(number|string)[]>(event => {
      tick += event.deltaTime;
      const at = tick * NOTATION_CONTROL_PPQ / midi.header.ticksPerBeat!;
      if (event.type === 'portPrefix') port = event.port;
      if (releases && event.type === 'noteOff') return [[at,port,event.channel,'off',event.noteNumber]];
      if (event.type === 'noteOn') return [[at,port,event.channel,'note',event.noteNumber]];
      if (event.type === 'controller') return [[at,port,event.channel,'cc',event.controllerType,event.value]];
      if (event.type === 'programChange') return [[at,port,event.channel,'program',event.programNumber]];
      if (event.type === 'pitchBend') return [[at,port,event.channel,'bend',event.value]];
      return [];
    });
  });
}

test('written controls follow the active device and instrument, preserving same-tick writes before attack',async () => {
  const source = score(declaration('P','<midi-device port="3"/><midi-instrument id="I"><midi-channel>6</midi-channel></midi-instrument>'),
    part('P',note('C') + '<sound><midi-instrument id="I"><midi-channel>8</midi-channel><midi-program>43</midi-program></midi-instrument></sound>' + note('D')));
  source.controlTracks = [track('P',6,[1,bend(-8192)],[960,cc(0,4)],[960,program(72)],[960,cc(0,6)],[960,bend(8191)],[1920,bend(0)])];
  for (const owner of [source, projectFromLeaf(source)]) {
    assert.deepEqual(await sends(owner), [
      [0,2,5,'program',0],[0,2,5,'note',60],[1,2,5,'bend',-8192],
      [960,2,7,'program',42],[960,2,7,'cc',0,4],[960,2,7,'program',72],[960,2,7,'cc',0,6],
      [960,2,7,'bend',8191],[960,2,7,'note',62],[1920,2,7,'bend',0],
    ]);
  }
});

test('automatic channels follow visible parts and retain independent controls in silent bars',async () => {
  const source = score(declaration('A') + declaration('B') + declaration('C'),
    part('A',note('C') + note('C')) + part('B',note('D') + note('D')) + part('C','<note><rest/><duration>2</duration></note>'));
  source.layouts = [{id:'solo',name:'Solo',partIds:['B']}];
  source.controlTracks = [track('B',1,[0,cc(11,74)]),track('C',1,[31,bend(-4097)])];
  for (const owner of [source,projectFromLeaf(source)]) {
    const all = await sends(owner);
    const channel = all.find(e => e[3] === 'note' && e[4] === 62)![2];
    assert.notEqual(channel,all.find(e => e[3] === 'note' && e[4] === 60)![2]);
    assert.deepEqual(all.filter(e => e[3] === 'cc'),[[0,0,channel,'cc',11,74]]);
    assert.deepEqual(all.filter(e => e[3] === 'bend'),[[31,0,2,'bend',-4097]]);
    assert.deepEqual(await sends(owner,'solo'),[
      [0,0,0,'program',0],[0,0,0,'cc',11,74],[0,0,0,'note',62],[960,0,0,'note',62],
    ]);
  }
});

test('a repeat replays the written track and restores the bend and expression at its entry',async () => {
  const source = score(declaration('P'),part('P', '<barline location="left"><repeat direction="forward"/></barline>' +
    note('C') + note('D') + '<barline location="right"><repeat direction="backward"/></barline>'));
  source.controlTracks = [track('P',1,[960,bend(701)],[960,cc(11,40)])];
  for (const owner of [source,projectFromLeaf(source)]) {
    const events = (await sends(owner)).filter(e => e[3] !== 'program');
    assert.deepEqual(events.map(([at,,,kind,...data]) => [at,kind,...data]), [
      [0,'note',60],[960,'bend',701],[960,'cc',11,40],[960,'note',62],
      [1920,'bend',0],[1920,'cc',11,127],[1920,'note',60],[2880,'bend',701],[2880,'cc',11,40],[2880,'note',62],
    ]);
  }
});

test('a project window reinstates the selected patch, pending bank and bend and omits the end boundary',async () => {
  const source = score(declaration('P'),part('P',note('C') + note('D')));
  source.controlTracks = [track('P',1,[10,cc(0,5)],[11,program(52)],[12,cc(0,8)],[13,bend(-1111)],[1600,bend(0)],[1920,cc(1,80)])];
  const project = projectFromLeaf(source,{playback:{current:{sourceStart:'1',sourceEnd:'2'}}});
  assert.deepEqual(await sends(project),[
    [0,0,0,'cc',0,5],[0,0,0,'program',52],[0,0,0,'cc',0,8],[0,0,0,'bend',-1111],[0,0,0,'note',62],[640,0,0,'bend',0],
  ]);
});

test('one instrument in a multi-instrument part receives its own bend, shared channels across parts reject conflicts',async () => {
  const source = importScoreDocument(routedPitchedXml);
  source.controlTracks = [track('P',2,[0,bend(-450)])];
  assert.deepEqual((await sends(source)).filter(e => e[3] === 'bend'),[[0,0,1,'bend',-450]]);
  const same = (id:string) => declaration(id,`<midi-instrument id="${id}I"><midi-channel>4</midi-channel></midi-instrument>`);
  const shared = score(same('A')+same('B'),part('A',note('C'))+part('B',note('D')));
  shared.controlTracks = [track('A',4,[100,bend(0)],[100,cc(1,0)],[100,cc(7,100)],[100,cc(11,127)])];
  for (const owner of [shared,projectFromLeaf(shared)]) {
    assert.deepEqual((await sends(owner)).filter(e => e[0] === 100),[
      [100,0,3,'bend',0],[100,0,3,'cc',1,0],[100,0,3,'cc',7,100],[100,0,3,'cc',11,127],
    ]);
  }
  shared.controlTracks = [track('A',4,[0,bend(511)])];
  for (const owner of [shared,projectFromLeaf(shared)]) await assert.rejects(exportScoreMidi(owner),/shared MIDI channel state/u);
});

test('a shared channel within one part receives a single controller send for all its instruments',async () => {
  const instrument = (id:string) => `<midi-instrument id="${id}"><midi-channel>10</midi-channel></midi-instrument>`;
  const source = score(declaration('P',instrument('I')+instrument('J')),
    part('P',note('C','<instrument id="I"/>') + note('D','<instrument id="J"/>')));
  source.controlTracks = [track('P',10,[0,cc(7,81)])];
  for (const owner of [source,projectFromLeaf(source)]) {
    assert.deepEqual((await sends(owner)).filter(e => e[3] !== 'program'),[
      [0,0,9,'cc',7,81],[0,0,9,'note',60],[960,0,9,'note',62],
    ]);
  }
});

test('part-routed Clip attacks and later occurrences share the notation receiver and reset its expression',async () => {
  const {document} = await importClipScore([{pitch:60,startTime:0,duration:2,velocity:83}],{title:'Clip',sourceEndBeat:4});
  document.groups[0]!.routing = 'part';
  document.controlTracks = [track('P1',1,[0,bend(23)],[0,program(31)],[960,cc(11,24)])];
  const project = projectFromLeaf(document), first = project.occurrences[0]!;
  project.occurrences.push({id:'second',sourceId:first.sourceId,laneId:first.id,at:'4'});
  const events = await sends(project);
  const passage = [[0,0,0,'bend',23],[0,0,0,'program',31],[0,0,0,'note',60],[960,0,0,'cc',11,24]];
  assert.deepEqual(events.filter(e => e[3] !== 'program' || e[4] !== 0),[
    ...passage,[3840,0,0,'cc',11,127],...passage.map(([tick,...e]) => [Number(tick)+3840,...e]),
  ]);
});

test('parameter increments are never synthesized at a repeat or a cropped project entry',async () => {
  const body = note('C') + note('D');
  const source = score(declaration('P'),part('P',body));
  source.controlTracks = [track('P',1,[960,cc(96,0)])];
  assert.deepEqual((await sends(source)).filter(e => e[3] === 'cc'),[[960,0,0,'cc',96,0]]);
  const crop = projectFromLeaf(source,{playback:{current:{sourceStart:'3/2',sourceEnd:'2'}}});
  await assert.rejects(exportScoreMidi(crop), /parameter selection/u);
  const repeated = score(declaration('P'),part('P',body + '<barline location="right"><repeat direction="backward"/></barline>'));
  const editor = await createScoreOwnerEditor(repeated);
  await assert.rejects(editor.apply([{type:'insert-midi-control',groupId:'notation',trackId:'P',tick:960,channel:1,control:cc(96,0)}],0),
    {code:'unsupported-musicxml'});
  assert.equal(editor.canUndo,false);
});

test('an unrelated MIDI limitation cannot mask a new shared-channel conflict on a project source',async () => {
  const same = (id:string) => declaration(id,`<midi-instrument id="${id}I"><midi-channel>4</midi-channel></midi-instrument>`);
  const source = score(declaration('X','<midi-instrument id="XI"><elevation>30</elevation></midi-instrument>') +
    same('A') + same('B') + declaration('C'),part('X',note('C')) + part('A',note('D')) + part('B',note('E')) + part('C',note('F')));
  const project = projectFromLeaf(source);
  const editor = await createScoreOwnerEditor(project);
  const scope = {sourceId:project.sources[0]!.id};
  const insert = {type:'insert-midi-control',groupId:'notation',trackId:'A',tick:100,channel:4,control:bend(110)} as const;
  await assert.rejects(editor.apply([insert],0,scope), /shared MIDI channel state/u);
  assert.equal(editor.canUndo,false);
  await editor.apply([{...insert,trackId:'C',channel:1}],0,scope);
  assert.equal(editor.inspectMidiControls({},scope).events[0]!.control.value,110);
});

test('a damper press at a new attack leaves the preceding note released in the score and project',async () => {
  const source = score(declaration('P'),part('P',note('C') + note('D')));
  source.controlTracks = [track('P',1,[960,cc(64,127)],[1600,cc(64,0)])];
  for (const owner of [source,projectFromLeaf(source)]) {
    const events = await sends(owner,undefined,true);
    assert.deepEqual(events.filter(e => e[0] === 960), [
      [960,0,0,'off',60],[960,0,0,'cc',64,127],[960,0,0,'note',62],
    ]);
  }
});

test('mid-measure repeat entries replay every same-tick write after the effective XML patch',async () => {
  const source = score(declaration('P','<midi-instrument id="I"><midi-program>14</midi-program></midi-instrument>'),
    part('P','<sound><midi-instrument id="I"><midi-program>43</midi-program></midi-instrument></sound>' +
      note('C') + '<sound forward-repeat="yes"/>' + note('D') + '<barline location="right"><repeat direction="backward"/></barline>'));
  source.controlTracks = [track('P',1,[0,program(72)],[960,cc(11,30)],[960,cc(11,80)],[1440,program(31)])];
  for (const owner of [source,projectFromLeaf(source)]) {
    const events = await sends(owner);
    assert.deepEqual(events.filter(e => e[3] === 'cc'),[
      [960,0,0,'cc',11,30],[960,0,0,'cc',11,80],[1920,0,0,'cc',11,30],[1920,0,0,'cc',11,80],
    ]);
    assert.deepEqual(events.filter(e => e[0] === 1920 && e[3] === 'program'),[[1920,0,0,'program',72]]);
  }
});

test('a control first used after a repeat stays outside the preceding passage',async () => {
  const source = score(declaration('P'),`<part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>
      ${note('C')}<barline location="right"><repeat direction="backward"/></barline></measure>
    <measure number="2">${note('D')}</measure></part>`);
  source.controlTracks = [track('P',1,[1440,cc(11,31)])];
  for (const owner of [source,projectFromLeaf(source)]) {
    assert.deepEqual((await sends(owner)).filter(e => e[3] === 'cc'),[[2400,0,0,'cc',11,31]]);
  }
});

test('admission isolates the changed instrument from an existing limitation in the same part',async () => {
  const source = importScoreDocument(routedPitchedXml.replace('<midi-program>72</midi-program>',
    '<midi-program>72</midi-program><elevation>57</elevation>'));
  const editor = await createScoreOwnerEditor(source);
  const insert = {type:'insert-midi-control',groupId:'notation',trackId:'P',tick:100,channel:2,control:bend(110)} as const;
  const saved = await editor.apply([insert],0);
  const event = editor.inspectMidiControls({}).events[0]!;
  assert.equal(event.channel,2);
  await assert.rejects(editor.apply([{...insert,type:'update-midi-control',eventId:event.eventId,channel:1}],1),
    {code:'unsupported-musicxml'});
  assert.deepEqual(editor.snapshot(),saved.document);
});
