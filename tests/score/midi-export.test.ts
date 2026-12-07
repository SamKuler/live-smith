import { midiGroup } from './support/performance.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import Fraction from 'fraction.js';
import { validatePlaybackMaps } from '../../src/score/midi-export-maps.js';
import { MidiOutputLimitation } from '../../src/score/midi-output-limitation.js';
import type { TimedEvent } from '../../src/score/midi-export.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importScoreDocument, createScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { writeMidiPerformance, parseMidiPerformance } from '../../src/score/midi-performance.js';

function decode(bytes: Uint8Array) {
  const midi = parseMidi(bytes), ppq = midi.header.ticksPerBeat!;
  const notes: { pitch: number; start: number; end: number; channel: number; velocity: number; release: number }[] = [];
  const events: (MidiEvent & { q: number })[] = [];
  for (const track of midi.tracks) {
    let tick = 0;
    const active = new Map<string, { q: number; velocity: number }[]>();
    for (const event of track) {
      tick += event.deltaTime; const q = tick / ppq; events.push({ ...event, q });
      if (event.type === 'noteOn' && event.velocity > 0) {
        const key = `${event.channel}:${event.noteNumber}`, values = active.get(key) ?? [];
        values.push({ q, velocity: event.velocity }); active.set(key, values);
      } else if (event.type === 'noteOff' || event.type === 'noteOn' && event.velocity === 0) {
        const origin = active.get(`${event.channel}:${event.noteNumber}`)?.shift(); assert.ok(origin);
        notes.push({ pitch: event.noteNumber, start: origin.q, end: q, channel: event.channel, velocity: origin.velocity, release: event.velocity });
      }
    }
    assert.ok([...active.values()].every(values => !values.length));
  }
  return { ppq, notes: notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch || a.end - b.end), events };
}
const n = (pitch: number, start: number, end: number) => ({ pitch, start, end });
const expected: Record<string, ReturnType<typeof n>[]> = {
  'piano-grandstaff': [n(60,0,2),n(64,0,1),n(67,2,4),n(60,4,6),n(48,0,4),n(53,4,8)],
  'piano-valid-ties': [n(67,0,2),n(60,2,6),n(64,0,4),n(48,0,4),n(62,6,8),n(65,4,8),n(53,4,8)],
  'tab-custom': [n(38,0,1),n(65,1,2),n(59,2,4)],
  'tuplet-6-8': [n(60,0,1/3),n(62,1/3,2/3),n(64,2/3,1),n(65,1,2.5),n(67,2.5,3)],
  'midmeasure-transpose-tempo': [n(58,0,1),n(60,1,2),n(64,2,3),n(65,3,4)],
  'repeat-pedal': [n(60,0,1),n(64,1,2),n(67,2,4),n(60,4,5),n(64,5,6),n(67,6,8)],
  'grace-following': [n(62,0,.25),n(60,.25,1),n(64,1,2),n(67,2,4)],
  'grace-repeat-pedal': [n(62,0,.25),n(60,.25,1),n(64,1,2),n(67,2,4),n(62,4,4.25),n(60,4.25,5),n(64,5,6),n(67,6,8)],
};
for (const [name, notes] of Object.entries(expected)) test(`derives ${name} with original note endpoints`, async () => {
  const document = importScoreDocument(readFileSync(new URL(`./support/midi-export/${name}.musicxml`, import.meta.url), 'utf8'));
  const original = JSON.stringify(document), result = decode(await exportScoreMidi(document));
  assert.deepEqual(result.notes.map(({ pitch, start, end }) => ({ pitch, start, end })), notes.sort((a,b)=>a.start-b.start||a.pitch-b.pitch));
  assert.ok(result.notes.every(note => note.velocity === 80));
  const meter = result.events.find(event => event.type === 'timeSignature'); assert.ok(meter?.type === 'timeSignature');
  assert.deepEqual([meter.numerator, meter.denominator], name === 'tuplet-6-8' ? [6,8] : [4,4]);
  if (name === 'midmeasure-transpose-tempo') assert.deepEqual(result.events.filter(event=>event.type==='setTempo').map(event=>[event.q,event.microsecondsPerBeat]), [[0,500000],[2,1000000]]);
  if (name.includes('repeat-pedal')) assert.deepEqual(result.events.filter(event=>event.type==='controller'&&event.controllerType===64).map(event=>[event.q,event.type === 'controller' ? event.value : undefined]), [[0,127],[2,0],[4,127],[6,0]]);
  assert.equal(JSON.stringify(document), original);
  assert.equal(parseMidiPerformance(await exportScoreMidi(document)).tracks.length, parseMidi(await exportScoreMidi(document)).tracks.length);
});
const note = (pitch = 'C', duration = 12, extra = '', attrs = '') => `<note ${attrs}>${extra}<pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice><type>quarter</type></note>`;
const grace = (attrs = '', type = 'eighth') => `<note><grace ${attrs}/><pitch><step>D</step><octave>4</octave></pitch><voice>1</voice><type>${type}</type></note>`;
const attributes = '<attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const score = (body: string, declaration = '') => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>${declaration}</score-part></part-list><part id="P1">${body}</part></score-partwise>`);
const measure = (body: string) => `<measure number="1">${body}</measure>`;

test('uses exact MIDI backing writer including retained opaque events', async () => {
  const bytes = Uint8Array.from(writeMidi({ header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'programChange',deltaTime:0,channel:2,programNumber:42}, {type:'sysEx',deltaTime:0,data:[1,2,0xf7]},
    {type:'noteOn',deltaTime:20,channel:2,noteNumber:60,velocity:71}, {type:'noteOff',deltaTime:123,channel:2,noteNumber:60,velocity:33}, {type:'endOfTrack',deltaTime:4},
  ]]}));
  const document = (await importMidiScore(bytes, { title: 'Original' })).document;
  assert.deepEqual(await exportScoreMidi(document), writeMidiPerformance(midiGroup(document).performance));
});
test('exports a zero-note score with tempo and meter', async () => {
  const result = decode(await exportScoreMidi(createScoreDocument({title:'Silence',parts:[{id:'P1',name:'Piano',presetId: 'treble-staff'}],measures:1,meter:{beats:3,beatType:4}})));
  assert.deepEqual(result.notes, []); assert.ok(result.events.some(event=>event.type==='setTempo')); assert.ok(result.events.some(event=>event.type==='timeSignature'&&event.numerator===3));
});
test('grace defaults, explicit borrowed previous time, groups and make-time', async () => {
  const cases = [
    {body: grace()+note(), expected:[n(62,0,1/8),n(60,1/8,1)]},
    {body: grace('slash="yes"')+note('C',96), expected:[n(62,0,.5),n(60,.5,8)]},
    {body: note()+grace('steal-time-previous="25"')+note('E'),expected:[n(60,0,.75),n(62,.75,1),n(64,1,2)]},
    {body: grace('steal-time-following="25"')+grace('steal-time-following="25"','16th')+note(),expected:[n(62,0,1/6),n(62,1/6,1/4),n(60,1/4,1)]},
    {body: grace('make-time="3"')+note()+note('E'),expected:[n(62,0,.25),n(60,.25,1.25),n(64,1.25,2.25)]},
  ];
  for (const value of cases) assert.deepEqual(decode(await exportScoreMidi(score(measure(attributes+value.body)))).notes.map(({pitch,start,end})=>({pitch,start,end})),value.expected);
  await assert.rejects(exportScoreMidi(score(measure(attributes+grace('steal-time-following="100"')+note()))),/positive duration/u);
  await assert.rejects(exportScoreMidi(score(measure(attributes+grace('steal-time-previous="25"')+note()))),/adjacent note/u);
});
test('applies note attack/release and percent dynamics, channel/program/bank/volume/pan and pedal controls', async () => {
  const declaration = '<midi-instrument id="I1"><midi-channel>4</midi-channel><midi-bank>130</midi-bank><midi-program>42</midi-program><volume>50</volume><pan>0</pan></midi-instrument>';
  const document = score(measure(attributes+'<direction><direction-type><words>piano</words></direction-type><sound dynamics="50" soft-pedal="yes" sostenuto-pedal="50"/></direction>'+note('C',12,'','attack="3" release="-3" end-dynamics="40"')+note('E',12,'','dynamics="100"')),declaration);
  const result=decode(await exportScoreMidi(document));
  assert.deepEqual(result.notes.map(({pitch,start,end,channel,velocity,release})=>({pitch,start,end,channel,velocity,release})),[
    {pitch:60,start:.25,end:.75,channel:3,velocity:45,release:36},{pitch:64,start:1,end:2,channel:3,velocity:90,release:64},
  ]);
  assert.ok(result.events.some(event=>event.type==='programChange'&&event.programNumber===41&&event.channel===3));
  assert.deepEqual(result.events.filter(event=>event.type==='controller').map(event=>[event.controllerType,event.value]),[[0,1],[32,1],[7,64],[10,64],[67,127],[66,64]]);
});
test('maps sound offsets, meter changes and restores tempo on repeated playback', async () => {
  const direction='<direction><direction-type><words>slow</words></direction-type><offset>6</offset><sound tempo="60"><offset>3</offset></sound></direction>';
  const body=measure(attributes+'<barline location="left"><repeat direction="forward"/></barline>'+direction+note()+note('E')+'<attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes>'+note('F',24)+'<barline><repeat direction="backward"/></barline>');
  const result=decode(await exportScoreMidi(score(body)));
  assert.deepEqual(result.events.filter(event=>event.type==='setTempo').map(event=>[event.q,event.microsecondsPerBeat]),[[0,500000],[.25,1000000],[4,500000],[4.25,1000000]]);
  assert.deepEqual(result.events.filter(event=>event.type==='timeSignature').map(event=>[event.q,event.numerator]),[[0,4],[2,2],[4,4],[6,2]]);
});
test('expands three passes and first/second endings with bounded common measure sequence', async () => {
  const forward='<barline location="left"><repeat direction="forward"/></barline>', back='<barline location="right"><repeat direction="backward" times="3"/></barline>';
  assert.equal(decode(await exportScoreMidi(score(measure(attributes+forward+note()+back)))).notes.length,3);
  const first='<barline location="left"><ending type="start" number="1"/></barline>', firstEnd='<barline location="right"><ending type="stop" number="1"/><repeat direction="backward"/></barline>';
  const second='<barline location="left"><ending type="start" number="2"/></barline>';
  const result=decode(await exportScoreMidi(score(measure(attributes+forward+note())+measure(first+note('E')+firstEnd)+measure(second+note('G')+'<barline><ending type="stop" number="2"/></barline>'))));
  assert.deepEqual(result.notes.map(note=>[note.pitch,note.start,note.end]),[[60,0,1],[64,1,2],[60,2,3],[67,3,4]]);
});
test('keeps independent default and explicit unisons with copied controls and rejects ambiguous sound ties', async () => {
  const body=measure(attributes+'<direction><direction-type><pedal type="start"/></direction-type></direction>'+note('C',24)+note('C',12,'<chord/>'));
  for(const declaration of ['', '<midi-instrument id="I"><midi-channel>1</midi-channel></midi-instrument>']) {
    const result=decode(await exportScoreMidi(score(body,declaration)));
    assert.deepEqual(result.notes.map(note=>[note.start,note.end]),[[0,1],[0,2]]);
    assert.equal(new Set(result.notes.map(note=>note.channel)).size,2);
    for(const note of result.notes) assert.ok(result.events.some(event=>event.type==='controller'&&event.channel===note.channel&&event.controllerType===64&&event.value===127&&event.q===0));
  }
  await assert.rejects(exportScoreMidi(score(measure(attributes+note('C',12,'<tie type="stop"/>')))),/sound tie/u);
});
test('chooses exact PPQN where possible, bounds quantization and refuses collapsed durations', async () => {
  const body=measure('<attributes><divisions>7</divisions></attributes>'+note('C',1));
  const result=decode(await exportScoreMidi(score(body))); assert.equal(result.ppq,3360); assert.equal(result.notes[0]!.end,1/7);
  const quantized=decode(await exportScoreMidi(score(measure('<attributes><divisions>100003</divisions></attributes>'+note('C',10000)))));
  assert.equal(quantized.ppq,32760); assert.ok(Math.abs(quantized.notes[0]!.end-10000/100003)<=1/65520);
  await assert.rejects(exportScoreMidi(score(measure('<attributes><divisions>1000000</divisions></attributes>'+note('C',1)))),/tick grid/u);
});
test('rejects unsupported explicit playback commands and actual readback capacities', async () => {
  for (const command of ['<sound pizzicato="yes"/>','<sound pan="0"/>','<sound><swing><straight/></swing></sound>']) {
    await assert.rejects(exportScoreMidi(score(measure(attributes+command+note()))),/measure 1: MIDI export cannot render /u);
  }
  await assert.rejects(exportScoreMidi(score(measure(attributes+note('C',1200012)))),/100000/u);
  await assert.rejects(exportScoreMidi(score(measure(attributes+Array.from({length:4097},()=>note()).join('')))),/4096/u);
  const hugeRepeat='<barline location="left"><repeat direction="forward"/></barline>'+note('C',48)+'<barline><repeat direction="backward" times="100000"/></barline>';
  await assert.rejects(exportScoreMidi(score(measure(attributes+hugeRepeat))),/4096|100000/u);
});
test('plays sound XML identity metadata while rejecting unknown sound attributes', async () => {
  const content = (identity: string) => score(measure(attributes + `<sound ${identity} tempo="90"/>` + note()));
  const ordinary = await exportScoreMidi(content('id="tempo-site"'));
  const namespaced = await exportScoreMidi(content('xml:id="tempo-site"'));
  assert.deepEqual(namespaced, ordinary);
  const { events, notes } = decode(namespaced);
  const tempo = events.filter(event => event.type === 'setTempo').at(-1)!;
  assert.deepEqual([tempo.q, tempo.microsecondsPerBeat], [0, 666667]);
  assert.deepEqual(notes.map(({ pitch, start, end }) => ({ pitch, start, end })), [n(60, 0, 1)]);
  await assert.rejects(exportScoreMidi(content('xml:lang="en"')), /playback attribute xml:lang/u);
  const vendor = importScoreDocument(content('id="tempo-site"').xml
    .replace('<sound id="tempo-site"', '<sound x:id="tempo-site"')
    .replace('<score-partwise', '<score-partwise xmlns:x="urn:engraver"'));
  await assert.rejects(exportScoreMidi(vendor), /playback attribute x:id/u);
});
test('cancels before parsing and during repeated expansion without changing the document', async () => {
  const before=new AbortController(); before.abort(); await assert.rejects(exportScoreMidi(score(measure(attributes+note())),{signal:before.signal}),{name:'AbortError'});
  const document=score(measure(attributes+'<barline location="left"><repeat direction="forward"/></barline>'+note()+'<barline><repeat direction="backward" times="100000"/></barline>'));
  const original=JSON.stringify(document), during=new AbortController(); const pending=exportScoreMidi(document,{signal:during.signal});
  setImmediate(()=>setImmediate(()=>during.abort())); await assert.rejects(pending,{name:'AbortError'}); assert.equal(JSON.stringify(document),original);
});


test('preserves explicit device ports across parts and one global tempo on replay', async () => {
  const declaration=(id:string,port:number)=>`<score-part id="${id}"><part-name>${id}</part-name><midi-device port="${port}"/><midi-instrument id="I${id}"><midi-channel>4</midi-channel><midi-program>2</midi-program></midi-instrument></score-part>`;
  const forward='<barline location="left"><repeat direction="forward"/></barline>',back='<barline><repeat direction="backward"/></barline>';
  const document=importScoreDocument(`<score-partwise><part-list>${declaration('P1',2)}${declaration('P2',3)}</part-list><part id="P1">${measure(attributes+forward+'<sound tempo="90"/>'+note()+back)}</part><part id="P2">${measure(attributes+note())}</part></score-partwise>`);
  const result=decode(await exportScoreMidi(document));
  assert.equal(result.notes.length,4);assert.ok(result.notes.every(note=>note.channel===3));
  assert.deepEqual(result.events.filter(event=>event.type==='portPrefix').map(event=>event.port),[1,2]);
  assert.equal(result.events.filter(event=>event.type==='setTempo'&&event.microsecondsPerBeat===666667).length,2);
  const maps=result.events.filter(event=>event.type==='setTempo'); assert.ok(maps.at(-1)?.type==='setTempo'&&maps.at(-1)?.microsecondsPerBeat===666667);
});
test('shared program failures follow the physical owners and their transition values across display-name changes', async () => {
  const conflict = async (label: string, program: number) => {
    const parts = [['A',label,12],['B','Gallery',program]] as const;
    const declarations = parts.map(([id,name,value]) => `<score-part id="${id}"><part-name>${name}</part-name><midi-instrument id="${id}-i"><midi-channel>7</midi-channel><midi-program>${value}</midi-program></midi-instrument></score-part>`).join('');
    const bodies = parts.map(([id]) => `<part id="${id}">${measure(attributes+note())}</part>`).join('');
    const document = importScoreDocument(`<score-partwise><part-list>${declarations}</part-list>${bodies}</score-partwise>`);
    return exportScoreMidi(document).then(() => assert.fail('Conflicting programs exported'), (error: unknown) => {
      assert.ok(error instanceof MidiOutputLimitation);
      return error;
    });
  };
  const initial = await conflict('South',14), renamed = await conflict('North',14), changed = await conflict('North',15);
  assert.equal(initial.address,'0:6');
  assert.notEqual(initial.message,renamed.message);
  assert.equal(renamed.message,changed.message);
  assert.ok(initial.matches(renamed));
  assert.equal(renamed.matches(changed),false);
});
test('preserves cumulative playback instrument changes and unpitched mapping', async () => {
  const declaration='<midi-instrument id="I1"><midi-channel>10</midi-channel><midi-program>1</midi-program><midi-unpitched>39</midi-unpitched></midi-instrument>';
  const unpitched='<note><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>12</duration><type>quarter</type></note>';
  const body=attributes+unpitched+'<sound><midi-instrument id="I1"><midi-program>42</midi-program></midi-instrument></sound>'+unpitched+'<sound><midi-instrument id="I1"><volume>50</volume></midi-instrument></sound>'+unpitched;
  const result=decode(await exportScoreMidi(score(measure(body),declaration)));
  assert.deepEqual(result.notes.map(note=>[note.pitch,note.start,note.end,note.channel]),[[38,0,1,9],[38,1,2,9],[38,2,3,9]]);
  assert.deepEqual(result.events.filter(event=>event.type==='programChange').map(event=>[event.q,event.programNumber]),[[0,0],[1,41]]);
  assert.deepEqual(result.events.flatMap(event=>event.type==='controller' && event.controllerType===7 ? [[event.q,event.value]] : []),[[2,64]]);
});
function patchesAtAttacks(result: ReturnType<typeof decode>) {
  const channels = new Map<number,{high:number; low:number; active:number; program:number}>();
  const attacks = [];
  for (const event of result.events) {
    if (!('channel' in event)) continue;
    const state = channels.get(event.channel) ?? {high:0, low:0, active:0, program:0};
    if (event.type === 'controller' && event.controllerType === 0) state.high = event.value;
    if (event.type === 'controller' && event.controllerType === 32) state.low = event.value;
    const pending = state.high * 128 + state.low;
    if (event.type === 'programChange') { state.active = pending; state.program = event.programNumber; }
    if (event.type === 'noteOn') attacks.push([event.noteNumber, state.active, state.program, pending]);
    channels.set(event.channel,state);
  }
  return attacks;
}

for (const channel of ['automatic', 'explicit']) test(`a repeat restores the active patch on an ${channel} channel before the pending bank`, async () => {
  const declaration = `<midi-instrument id="I1">${channel === 'explicit' ? '<midi-channel>1</midi-channel>' : ''}<midi-bank>130</midi-bank><midi-program>42</midi-program></midi-instrument>`;
  const change = (patch: string) => `<sound><midi-instrument id="I1">${patch}</midi-instrument></sound>`;
  const first = measure(attributes + note() + change('<midi-bank>259</midi-bank>') + note('D'));
  const repeated = '<measure number="2"><barline location="left"><repeat direction="forward"/></barline>' +
    change('<volume>50</volume>') + note('E') + change('<midi-program>74</midi-program>') + note('F') +
    '<barline location="right"><repeat direction="backward"/></barline></measure>';
  const result = decode(await exportScoreMidi(score(first + repeated,declaration)));
  assert.deepEqual(patchesAtAttacks(result), [
    [60,129,41,129],[62,129,41,258],
    [64,129,41,258],[65,258,73,258],
    [64,129,41,258],[65,258,73,258],
  ]);
});

test('moving an instrument to a new channel carries its active patch and the next bank separately', async () => {
  const declaration = '<midi-instrument id="I1"><midi-channel>1</midi-channel><midi-bank>130</midi-bank><midi-program>42</midi-program></midi-instrument>';
  const change = (patch: string) => `<sound><midi-instrument id="I1">${patch}</midi-instrument></sound>`;
  const body = attributes + note() + change('<midi-bank>259</midi-bank>') + note('D') +
    change('<midi-channel>5</midi-channel>') + note('E') + change('<midi-program>74</midi-program>') + note('F');
  const result = decode(await exportScoreMidi(score(measure(body),declaration)));
  assert.deepEqual(result.notes.map(note => note.channel),[0,0,4,4]);
  assert.deepEqual(patchesAtAttacks(result), [[60,129,41,129],[62,129,41,258],[64,129,41,258],[65,258,73,258]]);
});

test('a program at the repeat entry reads the prior bank before a same-beat bank change', async () => {
  const declaration = '<midi-instrument id="I1"><midi-channel>1</midi-channel><midi-bank>131</midi-bank><midi-program>1</midi-program></midi-instrument>';
  const body = attributes + '<barline location="left"><repeat direction="forward"/></barline>' +
    '<sound><midi-instrument id="I1"><midi-program>20</midi-program></midi-instrument></sound>' +
    '<sound><midi-instrument id="I1"><midi-bank>259</midi-bank></midi-instrument></sound>' +
    note() + '<barline location="right"><repeat direction="backward"/></barline>';
  const result = decode(await exportScoreMidi(score(measure(body),declaration)));
  assert.deepEqual(patchesAtAttacks(result), [[60,130,19,258],[60,130,19,258]]);
});

test('shared MIDI receivers reject equal program numbers that select different banks at the same beat', async () => {
  const ids = ['A','B'];
  const declarations = ids.map(id => `<score-part id="${id}"><part-name>${id}</part-name><midi-instrument id="${id}-i"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>`).join('');
  const commands = (id:string,reverse:boolean) => {
    const messages = ['<midi-bank>130</midi-bank>','<midi-program>9</midi-program>'];
    if (reverse) messages.reverse();
    return messages.map(data => `<sound><midi-instrument id="${id}-i">${data}</midi-instrument></sound>`).join('');
  };
  const source = (reverse:boolean) => {
    const parts = ids.map(id => `<part id="${id}">${measure(attributes + note() + commands(id,reverse && id==='B') + note(id==='A'?'D':'E'))}</part>`).join('');
    return importScoreDocument(`<score-partwise><part-list>${declarations}</part-list>${parts}</score-partwise>`);
  };
  assert.equal(decode(await exportScoreMidi(source(false))).notes.length,4);
  await assert.rejects(exportScoreMidi(source(true)),/shared MIDI channel state/u);
});
test('rejects track overflow and preserves document state on export failure', async () => {
  const declarations=Array.from({length:32},(_,i)=>`<score-part id="P${i}"><part-name>Piano</part-name><midi-device port="1">Port</midi-device><midi-instrument id="I${i}"><midi-channel>1</midi-channel></midi-instrument></score-part>`).join('');
  const parts=Array.from({length:32},(_,i)=>`<part id="P${i}">${measure(attributes+'<note><rest/><duration>12</duration><type>quarter</type></note>')}</part>`).join('');
  const document=importScoreDocument(`<score-partwise><part-list>${declarations}</part-list>${parts}</score-partwise>`),original=JSON.stringify(document);
  await assert.rejects(exportScoreMidi(document),/32 tracks/u);assert.equal(JSON.stringify(document),original);
});

test('make-time keeps explicit tempo and pedal active for the inserted grace interval', async () => {
  const document=score(measure(attributes+'<sound tempo="60" damper-pedal="yes"/>'+grace('make-time="3"')+note()));
  const result=decode(await exportScoreMidi(document));
  assert.ok(result.events.some(event=>event.type==='setTempo'&&event.microsecondsPerBeat===1000000&&event.q===0));
  assert.ok(result.events.some(event=>event.type==='controller'&&event.controllerType===64&&event.value===127&&event.q===0));
  assert.deepEqual(result.notes.map(({pitch,start,end})=>({pitch,start,end})),[n(62,0,.25),n(60,.25,1.25)]);
});

test('pedal change emits release then the explicit half-pedal value at one beat', async () => {
  const document=score(measure(attributes+'<sound damper-pedal="yes"/>'+note()+'<direction><direction-type><pedal type="change"/></direction-type><sound damper-pedal="50"/></direction>'+note('E')));
  const result=decode(await exportScoreMidi(document));
  assert.deepEqual(result.events.filter(event=>event.type==='controller'&&event.controllerType===64).map(event=>[event.q,event.type==='controller'?event.value:undefined]),[[0,127],[1,0],[1,64]]);
});

function channelPerformance(bytes: Uint8Array) {
  const midi=parseMidi(bytes), events=midi.tracks.flatMap((track,ti)=>{
    let tick=0,port=0;
    return track.map((event,ei)=>{tick+=event.deltaTime;if(event.type==='portPrefix')port=event.port;return {event,q:tick/midi.header.ticksPerBeat!,port,ti,ei};});
  }).sort((a,b)=>a.q-b.q||a.ti-b.ti||a.ei-b.ei);
  const state=new Map<string,{program:number;pedal:number}>(), notes:{q:number;pitch:number;program:number;pedal:number}[]=[];
  for(const value of events){
    const event=value.event;if(!('channel' in event))continue;
    const key=`${value.port}:${event.channel}`, current=state.get(key)??{program:0,pedal:0};
    if(event.type==='programChange')current.program=event.programNumber;
    if(event.type==='controller'&&event.controllerType===64)current.pedal=event.value;
    if(event.type==='noteOn'&&event.velocity>0)notes.push({q:value.q,pitch:event.noteNumber,...current});
    state.set(key,current);
  }
  return {midi,notes};
}
test('format 1 places its global tempo and meter map in the first track',async()=>{
  const {midi}=channelPerformance(await exportScoreMidi(score(measure(attributes+'<sound tempo="60"/>'+note()))));
  assert.equal(midi.header.format,1);
  assert.ok(midi.tracks[0]!.some(event=>event.type==='setTempo'&&event.microsecondsPerBeat===1000000));
  assert.ok(midi.tracks[0]!.some(event=>event.type==='timeSignature'));
  assert.ok(midi.tracks.slice(1).every(track=>track.every(event=>event.type!=='setTempo'&&event.type!=='timeSignature')));
});
test('repeat jump restores declared program and initially released pedal across channel playback',async()=>{
  const declaration='<midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument>';
  const document=score(measure(attributes+'<barline location="left"><repeat direction="forward"/></barline>'+note()+'<sound damper-pedal="yes"><midi-instrument id="I1"><midi-program>42</midi-program></midi-instrument></sound>'+note('E')+'<barline><repeat direction="backward"/></barline>'),declaration);
  assert.deepEqual(channelPerformance(await exportScoreMidi(document)).notes,[
    {q:0,pitch:60,program:0,pedal:0},{q:1,pitch:64,program:41,pedal:127},{q:2,pitch:60,program:0,pedal:0},{q:3,pitch:64,program:41,pedal:127},
  ]);
});
const sharedRoutingScore=(otherProgram:number,control='')=>importScoreDocument(`<score-partwise><part-list>${[1,2].map(id=>`<score-part id="P${id}"><part-name>Piano</part-name><midi-instrument id="I${id}"><midi-channel>1</midi-channel><midi-program>${id===1?1:otherProgram}</midi-program></midi-instrument></score-part>`).join('')}</part-list>${[1,2].map(id=>`<part id="P${id}">${measure(attributes+(id===2?control:'')+note(id===1?'C':'E')+note(id===1?'D':'F'))}</part>`).join('')}</score-partwise>`);
test('shared explicit routing requires equivalent cross-part program and controller timelines',async()=>{
  await assert.rejects(exportScoreMidi(sharedRoutingScore(42)),/shared MIDI.*state|MIDI.*routing.*conflict/u);
  await assert.rejects(exportScoreMidi(sharedRoutingScore(1,'<sound damper-pedal="yes"/>')),/shared MIDI.*state|MIDI.*routing.*conflict/u);
  assert.equal(channelPerformance(await exportScoreMidi(sharedRoutingScore(1))).notes.length,4);
});
test('mutually exclusive repeat-pass tempos share a source position without conflict',async()=>{
  const document=score(measure(attributes+'<barline location="left"><repeat direction="forward"/></barline><sound tempo="60" time-only="1"/><sound tempo="90" time-only="2"/>'+note()+'<barline><repeat direction="backward"/></barline>'));
  const maps=decode(await exportScoreMidi(document)).events.filter(event=>event.type==='setTempo');
  const effective=(q:number)=>maps.filter(event=>event.q<=q).at(-1);
  assert.equal(effective(0)?.type==='setTempo'?effective(0)?.microsecondsPerBeat:undefined,1000000);
  assert.equal(effective(1)?.type==='setTempo'?effective(1)?.microsecondsPerBeat:undefined,666667);
});
test('services cancellation within a single long measure of timed controls and rests',async()=>{
  const rest='<note><rest/><duration>1</duration><type>quarter</type></note>';
  const document=score(measure('<attributes><divisions>12</divisions></attributes>'+Array.from({length:6000},(_,index)=>`<sound dynamics="${40+index%30}"/>${rest}`).join('')));
  const controller=new AbortController(),start=performance.now();
  const pending=exportScoreMidi(document,{signal:controller.signal});
  setImmediate(()=>setImmediate(()=>controller.abort()));
  await assert.rejects(pending,{name:'AbortError'});
  assert.ok(performance.now()-start<1000,'single-measure cancellation must yield within the bounded fixture budget');
});

test('conditional instrument patches and dynamics use the same selected-pass source state',async()=>{
  const declaration='<midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument>';
  const document=score(measure(attributes+'<barline location="left"><repeat direction="forward"/></barline><sound time-only="1" dynamics="50"><midi-instrument id="I1"><midi-program>42</midi-program></midi-instrument></sound><sound time-only="2" dynamics="100"><midi-instrument id="I1"><volume>50</volume></midi-instrument></sound>'+note()+'<barline><repeat direction="backward"/></barline>'),declaration);
  assert.deepEqual(channelPerformance(await exportScoreMidi(document)).notes,[{q:0,pitch:60,program:41,pedal:0},{q:1,pitch:60,program:0,pedal:0}]);
  assert.deepEqual(decode(await exportScoreMidi(document)).notes.map(note=>note.velocity),[45,90]);
});
test('shared routing rejects a pedal release and redepress that would affect an independently held voice',async()=>{
  const document=importScoreDocument(`<score-partwise><part-list>${[1,2].map(id=>`<score-part id="P${id}"><part-name>Piano</part-name><midi-instrument id="I${id}"><midi-channel>1</midi-channel></midi-instrument></score-part>`).join('')}</part-list>${[1,2].map(id=>`<part id="P${id}">${measure(attributes+'<sound damper-pedal="yes"/>'+note(id===1?'C':'E')+(id===2?'<direction><direction-type><pedal type="change"/></direction-type></direction>':'')+note(id===1?'D':'F'))}</part>`).join('')}</score-partwise>`);
  await assert.rejects(exportScoreMidi(document),/shared MIDI channel state/u);
});

test('same-part instrument owners sharing explicit routing require equivalent playback states',async()=>{
  const declaration=(program:number)=>'<score-instrument id="IA"><instrument-name>A</instrument-name></score-instrument><score-instrument id="IB"><instrument-name>B</instrument-name></score-instrument><midi-instrument id="IA"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument><midi-instrument id="IB"><midi-channel>1</midi-channel><midi-program>'+program+'</midi-program></midi-instrument>';
  const body=measure(attributes+note('C').replace('</duration>','</duration><instrument id="IA"/>')+note('E').replace('</duration>','</duration><instrument id="IB"/>')+note('D').replace('</duration>','</duration><instrument id="IA"/>'));
  await assert.rejects(exportScoreMidi(score(body,declaration(42))),/shared MIDI channel state/u);
  const compatible=channelPerformance(await exportScoreMidi(score(body,declaration(1))));
  assert.deepEqual(compatible.notes.map(note=>note.program),[0,0,0]);
  const isolated=channelPerformance(await exportScoreMidi(score(body,declaration(42).replaceAll('<midi-channel>1</midi-channel>',''))));
  assert.deepEqual(isolated.notes.map(note=>note.program),[0,41,0]);
  const dynamic=body.replace(note('E').replace('</duration>','</duration><instrument id="IB"/>'),'<sound><midi-instrument id="IB"><midi-program>42</midi-program></midi-instrument></sound>'+note('E').replace('</duration>','</duration><instrument id="IB"/>'));
  await assert.rejects(exportScoreMidi(score(dynamic,declaration(1))),/shared MIDI channel state/u);
});
test('same-beat identical tempo maps keep the host responsive through completed export',async()=>{
  const document=score(measure(attributes+'<sound tempo="120"/>'.repeat(3000)+'<note><rest/><duration>12</duration><type>quarter</type></note>'));
  let running=true,previous=performance.now(),maxGap=0;
  const pulse=()=>{const now=performance.now();maxGap=Math.max(maxGap,now-previous);previous=now;if(running)setImmediate(pulse);};
  setImmediate(pulse);
  try{
    const decoded=decode(await exportScoreMidi(document));assert.equal(decoded.notes.length,0);
    assert.deepEqual(decoded.events.filter(event=>event.type==='setTempo').map(event=>event.microsecondsPerBeat),[500000]);
    assert.ok(maxGap<400,'same-beat map validation must stay within the bounded host-work interval');
  }finally{running=false;}
});

test('map conflict indexing services cancellation inside the map-validation stage and limits actual event work',async()=>{
  const event:Pick<TimedEvent,'at'|'event'>={at:new Fraction(0),event:{type:'setTempo',deltaTime:0,microsecondsPerBeat:500000}};
  const controller=new AbortController(),pending=validatePlaybackMaps(Array.from({length:3000},()=>event),controller.signal);
  setImmediate(()=>controller.abort());await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(validatePlaybackMaps(Array.from({length:400001},()=>event)),/processing budget/u);
  await assert.rejects(validatePlaybackMaps([event,{...event,event:{type:'setTempo',deltaTime:0,microsecondsPerBeat:1000000}}]),/conflicting simultaneous/u);
});

test('direction offsets affect playback only with sound=yes and child sound offsets own their time', async () => {
  for (const [offset, nested, expected] of [
    ['<offset>6</offset>', '', 0], ['<offset sound="no">6</offset>', '', 0], ['<offset sound="yes">6</offset>', '', 0.5],
    ['<offset sound="yes">6</offset>', '<offset>3</offset>', 0.25], ['<offset sound="no">6</offset>', '<offset sound="no">3</offset>', 0.25],
  ] as const) {
    const document=score(measure(attributes+`<direction><direction-type><words>Tempo</words></direction-type>${offset}<sound tempo="60">${nested}</sound></direction>`+note('C',48)));
    const events=decode(await exportScoreMidi(document)).events.filter(event=>event.type==='setTempo'&&event.microsecondsPerBeat===1000000);
    assert.deepEqual(events.map(event=>event.q),[expected]);
  }
});

test('simultaneous pedal controls retain source attribute ordering', async () => {
  const document=score(measure(attributes+'<sound sostenuto-pedal="yes" damper-pedal="no" soft-pedal="50"/>'+note()));
  const result=decode(await exportScoreMidi(document));
  assert.deepEqual(result.events.filter(event=>event.type==='controller').map(event=>[event.controllerType,event.value]),[[66,127],[64,0],[67,64]]);
});

test('conditional starts pair with their unique continuation on each playback pass', async () => {
  const xml = readFileSync(new URL('./support/midi-export/pass-ties.musicxml', import.meta.url), 'utf8');
  assert.deepEqual(decode(await exportScoreMidi(importScoreDocument(xml))).notes.map(note => [note.pitch, note.start, note.end]), [[60, 0, 2], [60, 2, 4]]);
  const ambiguous = xml.replace(/ time-only="[12]"/gu, '');
  await assert.rejects(exportScoreMidi(importScoreDocument(ambiguous)), /missing or ambiguous contiguous note/u);
  const silentAlternative = ambiguous.replace('<note id="a">', '<note id="a" dynamics="0">');
  assert.deepEqual(decode(await exportScoreMidi(importScoreDocument(silentAlternative))).notes.map(note => [note.start, note.end]), [[0, 2], [2, 4]]);
  const conditionalTies = ambiguous.replace('<tie type="start"/>', '<tie type="start" time-only="1"/>').replace('<tie type="start"/>', '<tie type="start" time-only="2"/>');
  assert.deepEqual(decode(await exportScoreMidi(importScoreDocument(conditionalTies))).notes.map(note => [note.start, note.end]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!), [[0, 1], [0, 2], [2, 3], [2, 4]]);
});


test('playback retains numbered parallel tie identities in one voice', async () => {
  const tie = (type: string, number: number) => `<tie type="${type}"/><notations><tied type="${type}" number="${number}"/></notations>`;
  const body = measure(attributes + note('C', 12, tie('start', 1)) + note('C', 12, '<chord/>' + tie('start', 2)) + note('C', 24, tie('stop', 2)) + note('C', 12, '<chord/>' + tie('stop', 1)));
  const result = decode(await exportScoreMidi(score(body)));
  assert.deepEqual(result.notes.map(note => [note.start, note.end]).sort((a, b) => a[1]! - b[1]!), [[0, 2], [0, 3]]);
  assert.equal(new Set(result.notes.map(note => note.channel)).size, 2);
});

test('silent alternatives preserve audible notes through alternate-ending playback in every source context', async () => {
  const { sourceContextScore } = await import('./support/playback-source-context.js');
  for (const mode of ['none', 'note', 'rounded', 'direction', 'conditional-direction', 'pass', 'cue'] as const) {
    const grouped = sourceContextScore(mode);
    for (const document of [grouped, importScoreDocument(grouped.xml)]) assert.deepEqual(decode(await exportScoreMidi(document)).notes.map(note => [note.pitch, note.start, note.end, note.velocity]), [[60, 4, 8, 80], [60, 12, 16, 80]], mode);
  }
});

test('scoped SMF export keeps exact bound unisons, shared track metadata, physical controls, conductor and trailing silence', async () => {
  const end = (deltaTime: number): MidiEvent => ({ type:'endOfTrack', deltaTime });
  const port = (port: number): MidiEvent => ({ type:'portPrefix', port, deltaTime:0 });
  const bytes = Uint8Array.from(writeMidi({ header:{format:1,numTracks:3,ticksPerBeat:480},tracks:[
    [port(2), { type:'setTempo', deltaTime:0, microsecondsPerBeat:700000 },
      { type:'timeSignature', deltaTime:0, numerator:3, denominator:4, metronome:36, thirtyseconds:8 },
      { type:'programChange', deltaTime:0, channel:3, programNumber:34 },
      { type:'controller', deltaTime:29, channel:3, controllerType:11, value:63 },
      { type:'marker', deltaTime:33, text:'entry' }, end(0)],
    [port(2), { type:'sysEx', deltaTime:0, data:[0x7d,0x01,0xf7] }, { type:'trackName', deltaTime:0, text:'Duet' },
      { type:'programChange', deltaTime:0, channel:7, programNumber:60 },
      { type:'noteOn', deltaTime:17, channel:3, noteNumber:60, velocity:84 },
      { type:'noteOn', deltaTime:0, channel:3, noteNumber:60, velocity:75 },
      { type:'noteOn', deltaTime:0, channel:7, noteNumber:67, velocity:88 },
      { type:'noteOff', deltaTime:446, channel:3, noteNumber:60, velocity:17 },
      { type:'noteOff', deltaTime:7, channel:3, noteNumber:60, velocity:28 },
      { type:'noteOff', deltaTime:4, channel:7, noteNumber:67, velocity:21 }, end(6)],
    [port(8), { type:'noteOn', deltaTime:7, channel:3, noteNumber:72, velocity:91 },
      { type:'controller', deltaTime:0, channel:3, controllerType:11, value:19 },
      { type:'noteOff', deltaTime:400, channel:3, noteNumber:72, velocity:31 }, end(993)],
  ] }));
  const { document } = await importMidiScore(bytes, {title:'Duet',grid:'1/16'});
  document.layouts = [{id:'solo',name:'Solo',partIds:['P1']},{id:'duo',name:'Duo',partIds:['P1','P3']},{id:'book',name:'Book'}];
  const original = JSON.stringify(document);
  const full = await exportScoreMidi(document);
  assert.deepEqual(await exportScoreMidi(document,{layoutId:'full-score'}), full);
  assert.deepEqual(await exportScoreMidi(document,{layoutId:'book'}), full);
  const result = decode(await exportScoreMidi(document,{layoutId:'solo'}));
  assert.deepEqual(result.notes.map(n=>[n.pitch,n.start*480,n.end*480,n.velocity,n.release,n.channel]),[[60,17,463,84,17,3],[60,17,470,75,28,3]]);
  assert.deepEqual(result.events.flatMap(e=>e.type==='controller' ? [[e.controllerType,e.value,e.q*480]] : []),[[11,63,29]]);
  assert.deepEqual(result.events.flatMap(e=>e.type==='programChange' ? [[e.channel,e.programNumber]] : []),[[3,34]]);
  assert.deepEqual(result.events.flatMap(e=>e.type==='sysEx' ? [Array.from(e.data)] : []),[[0x7d,1,0xf7]]);
  assert.deepEqual(result.events.flatMap(e=>e.type==='trackName' || e.type==='marker' ? [e.text] : []).sort(),['Duet','entry']);
  assert.deepEqual(result.events.flatMap(e=>e.type==='portPrefix' ? [e.port] : []).filter(p=>p!==2),[]);
  assert.deepEqual(result.events.flatMap(e=>e.type==='timeSignature' ? [[e.numerator,e.denominator,e.metronome]] : []),[[3,4,36]]);
  assert.deepEqual(result.events.flatMap(e=>e.type==='setTempo' ? [e.microsecondsPerBeat] : []),[700000]);
  assert.equal(Math.max(...result.events.map(e=>e.q))*480,1400);
  assert.deepEqual(decode(await exportScoreMidi(document,{layoutId:'duo'})).notes.map(n=>n.pitch),[72,60,60]);
  await assert.rejects(exportScoreMidi(document,{layoutId:'unknown'}),/existing score layout/u);
  assert.equal(JSON.stringify(document),original);
});

test('a hidden staff contributes its make-time, tempo and meter while its local instrument technique only blocks its own MIDI', async () => {
  const source = importScoreDocument(`<score-partwise version="4.0"><part-list>
    <score-part id="P1"><part-name>Lead</part-name></score-part><score-part id="P2"><part-name>Other</part-name></score-part></part-list>
    <part id="P1">${measure('<attributes><divisions>12</divisions></attributes>'+note('E'))}</part>
    <part id="P2">${measure(attributes+'<sound tempo="75" pizzicato="yes"/>'+grace('make-time="3"')+note())}</part></score-partwise>`);
  source.layouts = [{id:'lead',name:'Lead',partIds:['P1']}];
  await assert.rejects(exportScoreMidi(source),/pizzicato/u);
  const result = decode(await exportScoreMidi(source,{layoutId:'lead'}));
  assert.deepEqual(result.notes.map(n=>[n.pitch,n.start,n.end]),[[64,.25,1.25]]);
  assert.ok(result.events.some(e=>e.type==='setTempo' && e.microsecondsPerBeat===800000));
  assert.ok(result.events.some(e=>e.type==='timeSignature' && e.numerator===4));
});

test('a retained lyric and the following track-wide text keep distinct MIDI channel associations', async () => {
  const track: MidiEvent[] = [
    {type:'channelPrefix', deltaTime:0, channel:3}, {type:'lyrics', deltaTime:0, text:'Solo'},
    {type:'noteOn', deltaTime:0, channel:7, noteNumber:72, velocity:90},
    {type:'text', deltaTime:12, text:'Duet'},
    {type:'noteOn', deltaTime:0, channel:3, noteNumber:60, velocity:85},
    {type:'noteOff', deltaTime:455, channel:3, noteNumber:60, velocity:15},
    {type:'noteOff', deltaTime:0, channel:7, noteNumber:72, velocity:12},
    {type:'endOfTrack',deltaTime:13},
  ];
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[track]}));
  const {document} = await importMidiScore(bytes,{title:'Lyrics'});
  document.layouts=[{id:'solo',name:'Solo',partIds:[midiGroup(document).parts.find(p=>p.channel===4)!.partId]}];
  await assert.rejects(exportScoreMidi(document,{layoutId:'solo'}),/Track midi:track-0, tick 12:.*channel prefix/u);
  const full = decode(await exportScoreMidi(document));
  assert.deepEqual(full.events.flatMap(e=>e.type==='lyrics'||e.type==='text'?[e.text]:[]),['Solo','Duet']);
});

test('an omitted instrument can release after the written end of the score', async () => {
  const source = importScoreDocument(`<score-partwise version="4.0"><part-list>
    <score-part id="P1"><part-name>Lead</part-name></score-part><score-part id="P2"><part-name>Bell</part-name></score-part></part-list>
    <part id="P1">${measure(attributes+note('E',48))}</part>
    <part id="P2">${measure(attributes+note('C',48,'','release="24"'))}</part></score-partwise>`);
  source.layouts=[{id:'lead',name:'Lead',partIds:['P1']}];
  const solo=decode(await exportScoreMidi(source,{layoutId:'lead'})), full=decode(await exportScoreMidi(source));
  assert.deepEqual(solo.notes.map(n=>[n.pitch,n.end]),[[64,4]]);
  assert.equal(Math.max(...solo.events.map(e=>e.q)),6);
  assert.equal(Math.max(...full.events.map(e=>e.q)),6);
});

test('a hidden recorded release extends the file from its exact SMF endpoint below the engraved measure tail', async () => {
  const {document} = await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:80},
    {type:'noteOn',deltaTime:13,channel:1,noteNumber:71,velocity:85},
    {type:'noteOff',deltaTime:218,channel:0,noteNumber:60,velocity:14},
    {type:'noteOff',deltaTime:235,channel:1,noteNumber:71,velocity:18},
    {type:'endOfTrack',deltaTime:14},
  ]]})),{title:'Ensemble',grid:'1/16'});
  const {parseMusicXml,serializeMusicXml} = await import('../../src/score/xml.js');
  const {indexMusicXml} = await import('../../src/score/index.js');
  const xml=parseMusicXml(document.xml), target=[...indexMusicXml(xml).notes.values()].find(note=>note.view.midiPitch===71)!;
  target.element.setAttribute('release',String(new Fraction(target.divisions).mul(2).valueOf()));
  document.xml=serializeMusicXml(xml);document.layouts=[{id:'solo',name:'Solo',partIds:['P1']}];
  const full=decode(await exportScoreMidi(document)), solo=decode(await exportScoreMidi(document,{layoutId:'solo'}));
  assert.deepEqual(solo.notes.map(n=>[n.pitch,n.end*480]),[[60,231]]);
  assert.equal(Math.max(...full.events.map(e=>e.q))*480,1426);
  assert.equal(Math.max(...solo.events.map(e=>e.q))*480,1426);
});

test('part exports keep the performed end of routed hidden controls across leaf and project clocks', async () => {
  const declaration = '<score-instrument id="Bell"><instrument-name>Bell</instrument-name></score-instrument><midi-instrument id="Bell"><midi-program>9</midi-program></midi-instrument>';
  const hidden = note('C',48), rest = '<note><rest/><duration>48</duration><voice>1</voice><type>whole</type></note>';
  const atSix = (sound: string) => '<direction><direction-type><words>End</words></direction-type><offset sound="yes">24</offset>'+sound+'</direction>';
  const pedal = '<sound damper-pedal="no"/>', program = '<sound><midi-instrument id="Bell"><midi-program>43</midi-program></midi-instrument></sound>';
  for (const [body, control, leafEnd, projectEnd] of [
    [hidden,pedal,6,6],[hidden,program,6,6],[rest,pedal,6,4],
    [hidden,'<sound dynamics="75"/>',4,4],[hidden,'<sound time-only="2" damper-pedal="no"/>',4,4],
  ] as const) {
    const doc=importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Lead</part-name></score-part>
      <score-part id="P2"><part-name>Bell</part-name>${declaration}</score-part></part-list><part id="P1">${measure(attributes+note('E',48))}</part>
      <part id="P2">${measure(attributes+body+atSix(control))}</part></score-partwise>`);
    doc.layouts=[{id:'solo',name:'Solo',partIds:['P1']}];
    const project = {format:'score-project' as const,version:3 as const,revision:0,title:'Ensemble',sources:[{id:'take',document:structuredClone(doc)}],
      occurrences:[{id:'staff',sourceId:'take'}],layouts:[{id:'solo',name:'Solo',partIds:['staff-P1']}]};
    for (const [owner, end] of [[doc,leafEnd],[project,projectEnd]] as const) {
      const full=decode(await exportScoreMidi(owner)), solo=decode(await exportScoreMidi(owner,{layoutId:'solo'}));
      assert.equal(Math.max(...full.events.map(e=>e.q)),end);
      assert.equal(Math.max(...solo.events.map(e=>e.q)),end);
      assert.deepEqual(solo.notes.map(n=>[n.pitch,n.end]),[[64,4]]);
      assert.deepEqual(solo.events.filter(e=>e.q>4 && e.type!=='endOfTrack'),[]);
    }
  }
});

test('recorded note bindings select their resolved physical channel controls across source tracks', async () => {
  const bytes=Uint8Array.from(writeMidi({header:{format:1,numTracks:2,ticksPerBeat:480},tracks:[
    [{type:'portPrefix',deltaTime:0,port:4}, {type:'programChange',deltaTime:0,channel:1,programNumber:27},
      {type:'controller',deltaTime:0,channel:1,controllerType:11,value:42}, {type:'endOfTrack',deltaTime:480}],
    [{type:'portPrefix',deltaTime:0,port:4}, {type:'noteOn',deltaTime:10,channel:0,noteNumber:60,velocity:82},
      {type:'noteOff',deltaTime:100,channel:0,noteNumber:60,velocity:27}, {type:'noteOn',deltaTime:100,channel:1,noteNumber:67,velocity:72},
      {type:'noteOff',deltaTime:100,channel:1,noteNumber:67,velocity:41},{type:'endOfTrack',deltaTime:170}],
  ]}));
  const {document}=await importMidiScore(bytes,{title:'Duet'});
  const id=midiGroup(document).parts.find(p=>p.channel===1)!.partId;
  const {parseMusicXml,serializeMusicXml,childElements,child,appendElement}=await import('../../src/score/xml.js');
  const xml=parseMusicXml(document.xml), decl=childElements(child(xml.documentElement!,'part-list')!,'score-part').find(p=>p.getAttribute('id')===id)!;
  const instrument=appendElement(decl,'score-instrument'); instrument.setAttribute('id','Solo'); appendElement(instrument,'instrument-name','Lead');
  const route=appendElement(decl,'midi-instrument');route.setAttribute('id','Solo');appendElement(route,'midi-channel','2');
  document.xml=serializeMusicXml(xml);document.layouts=[{id:'solo',name:'Solo',partIds:[id]}];
  for (const [options,pitches] of [[{},[60,67]],[{layoutId:'solo'},[60]]] as const) {
    const file=decode(await exportScoreMidi(document,options));
    assert.deepEqual(file.notes.map(n=>n.pitch),pitches);
    assert.ok(file.notes.every(n=>n.channel===1));
    assert.deepEqual(file.events.flatMap(e=>e.type==='controller' && e.controllerType===11?[[e.channel,e.value,e.q]]:[]),[[1,42,0]]);
    assert.deepEqual(file.events.flatMap(e=>e.type==='programChange' ? [[e.channel,e.programNumber]]:[]),[[1,27]]);
  }
});

test('a hidden grace donor shares performed borrowing and release timing with the full score', async () => {
  const source=importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="A"><part-name>Lead</part-name></score-part><score-part id="B"><part-name>Bell</part-name></score-part></part-list>
    <part id="A">${measure(attributes+note('E',48))}</part>
    <part id="B">${measure(attributes+note('C',36,'','release="48"')+grace('steal-time-previous="25"')+note('G',12))}</part></score-partwise>`);
  source.layouts=[{id:'solo',name:'Solo',partIds:['A']}];
  const full=decode(await exportScoreMidi(source)),solo=decode(await exportScoreMidi(source,{layoutId:'solo'}));
  assert.equal(full.notes.find(n=>n.pitch===60)!.end,6.25);
  assert.deepEqual(solo.notes.map(n=>[n.pitch,n.end]),[[64,4]]);
  assert.equal(Math.max(...full.events.map(e=>e.q)),6.25);
  assert.equal(Math.max(...solo.events.map(e=>e.q)),6.25);
});

test('one native destination supplies original controls to both its bound and its handwritten instrument', async () => {
  const {parseMusicXml,serializeMusicXml,childElements,child,appendElement}=await import('../../src/score/xml.js');
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'portPrefix',deltaTime:0,port:5},
    {type:'controller',deltaTime:0,channel:0,controllerType:11,value:62},
    {type:'controller',deltaTime:0,channel:1,controllerType:11,value:42},
    {type:'noteOn',deltaTime:10,channel:0,noteNumber:60,velocity:82},
    {type:'noteOff',deltaTime:100,channel:0,noteNumber:60,velocity:27},
    {type:'noteOn',deltaTime:100,channel:1,noteNumber:67,velocity:72},
    {type:'noteOff',deltaTime:100,channel:1,noteNumber:67,velocity:41},{type:'endOfTrack',deltaTime:170},
  ]]}));
  const {document}=await importMidiScore(bytes,{title:'Duet'});
  const score=structuredClone(document),part=midiGroup(document).parts.find(p=>p.channel===1)!.partId, other=midiGroup(document).parts.find(p=>p.channel===2)!.partId;
  const xml=parseMusicXml(score.xml),root=xml.documentElement!;
  const decl=childElements(child(root,'part-list')!,'score-part').find(p=>p.getAttribute('id')===part)!;
  const body=childElements(root,'part').find(p=>p.getAttribute('id')===part)!;
  for (const id of ['lead','reply']) {
    const instrument=appendElement(decl,'score-instrument');instrument.setAttribute('id',id);appendElement(instrument,'instrument-name',id);
  }
  for (const [id,channel] of [['lead','2'],['reply','1']] as const) {
    const instrument=appendElement(decl,'midi-instrument');instrument.setAttribute('id',id);appendElement(instrument,'midi-channel',channel);
  }
  const notes=Array.from(body.getElementsByTagName('note')), bound=notes.find(node=>child(node,'pitch'))!, authored=notes.find(node=>child(node,'rest'))!;
  const pitch=xml.createElement('pitch');appendElement(pitch,'step','F');appendElement(pitch,'octave','4');authored.replaceChild(pitch,child(authored,'rest')!);
  for (const [node,id] of [[bound,'lead'],[authored,'reply']] as const) {
    const instrument=xml.createElement('instrument');instrument.setAttribute('id',id);node.insertBefore(instrument,child(node,'voice')!);
  }
  score.xml=serializeMusicXml(xml);score.layouts=[{id:'solo',name:'Solo',partIds:[part]}];
  const independent=parseMidiPerformance(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'portPrefix',deltaTime:0,port:5},{type:'controller',deltaTime:180,channel:0,controllerType:1,value:77},{type:'endOfTrack',deltaTime:300},
  ]]})));
  score.groups.push({id:'other-take',kind:'midi',parts:[{partId:other,trackId:independent.tracks[0]!.id,channel:1}],performance:independent,endpointResiduals:[]});
  for (const [options, hidden] of [[{},true],[{layoutId:'solo'},false]] as const) {
    const file=parseMidi(await exportScoreMidi(score,options));
    const attacks:number[][]=[], controls:number[][]=[];
    for (const track of file.tracks) {
      let port=0, tick=0;
      for (const event of track) {
        tick+=event.deltaTime;
        if (event.type==='portPrefix') port=event.port;
        if (event.type==='noteOn') attacks.push([port,event.channel,event.noteNumber,tick/file.header.ticksPerBeat!]);
        if (event.type==='controller') controls.push([port,event.channel,event.controllerType,event.value]);
      }
    }
    assert.deepEqual(attacks,[[5,1,60,10/480],[5,0,65,0.25],...(hidden ? [[5,1,67,210/480]] : [])]);
    assert.deepEqual(controls,[[5,0,11,62],[5,1,11,42],...(hidden ? [[5,0,1,77]] : [])]);
  }
});
