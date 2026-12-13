import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { projectPitchXml } from '../../src/score/layout-pitch.js';
import { contextAt, indexMusicXml } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { joinMovementXml } from '../../src/score/movement-join.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { child, childElements, parseMusicXml, xmlAddressOwners } from '../../src/score/xml.js';

const bar = (body: string, label = '1') => `<measure number="${label}">${body}</measure>`;
const note = (step: string, duration = 1, body = '') =>
  `<note id="${step}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration>${body}</note>`;
function score(music: string, id='P', program=1, bass?: string) {
  return `<score-partwise xmlns:v="urn:vendor" xmlns:xlink="http://www.w3.org/1999/xlink"><part-list>
    <score-part id="${id}"><part-name>Piano</part-name><score-instrument id="${id}i"><instrument-name>Grand</instrument-name></score-instrument>
    <midi-instrument id="${id}i"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument></score-part>
    ${bass ? '<score-part id="B1"><part-name>Bass</part-name></score-part>' : ''}</part-list>
    <part id="${id}">${music}</part>${bass ? '<part id="B1">'+bass+'</part>' : ''}</score-partwise>`;
}
async function playback(xml:string) {
  const midi = parseMidi(await exportScoreMidi(importScoreDocument(xml)));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.map(event => ({beat:(tick += event.deltaTime) / midi.header.ticksPerBeat!, event}));
  });
}

test('the second movement keeps its own XML addresses and references across the whole part', () => {
  const source = (part:string) => score(bar(`<bookmark id="mark"/>${note('C',1,`<instrument id="${part}i"/>`)}`) +
    bar('<link xlink:href="#%43"/><v:field type="t:custom" xml:id="data" v:refs="#C  mark #data"/>', '2'),part);
  const withType = (part: string) => source(part).replace('<score-partwise', `<score-partwise xmlns:t="urn:${part}"`);
  const right = withType('R').replace('<part id="R">','<part id="R" xml:id="body">')
    .replace('<bookmark','<link xlink:href="#body"/><bookmark');
  const {xml,ids,partIds} = joinMovementXml(withType('L'),right);
  const doc = parseMusicXml(xml), owners = xmlAddressOwners(Array.from(doc.getElementsByTagName('*')));
  assert.equal(partIds.get('R'), 'L');
  assert.equal(ids.get('Ri'), 'Li');
  assert.equal([...owners.values()].includes(null), false);
  const notes = indexMusicXml(doc).view.notes;
  assert.deepEqual(notes.map(n=>[n.id,n.partId,n.instrumentId]), [['C','L','Li'],[ids.get('C'),'L','Li']]);
  assert.equal(bookmarkTarget(owners.get(ids.get('mark')!)!), owners.get(ids.get('C')!));
  const body = doc.getElementsByTagName('link')[1]!.getAttribute('xlink:href')!.slice(1);
  assert.equal(owners.get(body),child(doc.documentElement!,'part'));
  assert.equal(doc.getElementsByTagName('link')[2]!.getAttribute('xlink:href'), '#'+ids.get('C'));
  assert.equal(owners.get('data')!.lookupNamespaceURI('t'),'urn:L');
  assert.equal(owners.get(ids.get('data')!)!.lookupNamespaceURI('t'),'urn:R');
  assert.equal(owners.get(ids.get('data')!)!.getAttribute('v:refs'), `#${ids.get('C')}  ${ids.get('mark')} #${ids.get('data')}`);
});

test('a fresh movement resets omitted staff declarations, divisions and performed controls at the opening beat', async () => {
  const left = score(bar(`<attributes><divisions>4</divisions><key><fifths>3</fifths></key>
    <time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef>
    <staff-details><staff-lines>6</staff-lines><capo>3</capo></staff-details><transpose><chromatic>-2</chromatic></transpose></attributes>
    <sound tempo="60" dynamics="50" damper-pedal="yes"><midi-instrument id="Pi"><midi-program>9</midi-program></midi-instrument></sound>${note('C',4)}`));
  const right = score(bar('<print><measure-numbering>system</measure-numbering></print><bookmark id="entry"/>'+note('C'),'0')+
    bar('<sound tempo="80"/>'+note('D')),'Q');
  const {xml,ids} = joinMovementXml(left,right);
  const doc = parseMusicXml(xml), index = indexMusicXml(doc), entered = index.measures[1]!;
  assert.deepEqual(index.view.parts[0]!.measures.map(m=>[m.number,m.at,m.duration]), [['1','0','1'],['0','1','1'],['1','2','1']]);
  assert.equal(child(entered.element,'print')!.getAttribute('new-system'),'yes');
  assert.equal(childElements(entered.element,'print').length,1);
  assert.equal(bookmarkTarget(child(entered.element,'bookmark')!),index.notes.get(ids.get('C')!)!.element);
  const context = contextAt(entered,entered.contexts[0]!.at,1);
  assert.equal(child(context.key!,'fifths')?.textContent,'0');
  assert.equal(context.clef,'G');
  assert.equal(context.tuning?.length,5);
  assert.equal(entered.meterGroups,null);
  const played = await playback(xml);
  assert.deepEqual(played.flatMap(({beat,event:e})=>e.type==='noteOn'?[[beat,e.noteNumber,e.velocity]]:[]),[[0,58,45],[1,60,80],[2,62,80]]);
  assert.deepEqual(played.flatMap(({beat,event:e})=>e.type==='setTempo'?[[beat,e.microsecondsPerBeat]]:[]).filter(([at])=>at!>0),[[1,500000],[2,750000]]);
  assert.ok(played.some(({beat,event:e})=>beat===1 && e.type==='programChange' && e.programNumber===0));
  assert.ok(played.some(({beat,event:e})=>beat===1 && e.type==='controller' && e.controllerType===64 && e.value===0));
});

test('ordinary repeats and a second movement with its own implied repeat origin play in order', async () => {
  const back = '<barline><repeat direction="backward"/></barline>';
  const left = score(bar(note('C')+back));
  const right = score(bar(note('D'))+bar(note('E')+back,'2'));
  const played = await playback(joinMovementXml(left,right).xml);
  const unscoped = score(bar(note('F').replace('<note ', '<note time-only="1" ')));
  assert.throws(()=>joinMovementXml(left,unscoped),/playback route/);
  assert.deepEqual(played.flatMap(({event:e})=>e.type==='noteOn'?[e.noteNumber]:[]),[60,60,62,64,62,64]);
});

test('an opening tempo in a different part wins over the outgoing tempo', async () => {
  const left = score(bar('<sound tempo="75"/>'+note('C')), 'P',1,bar(note('F')));
  const right = score(bar(note('C')), 'P',1,bar('<sound tempo="90"/>'+note('E')));
  const played = await playback(joinMovementXml(left,right).xml);
  assert.deepEqual(played.flatMap(({beat,event:e})=>beat===1 && e.type==='setTempo'?[e.microsecondsPerBeat]:[]), [666667]);
});

test('mismatched instruments, incomplete parts and references to discarded metadata cannot silently change the join', () => {
  const one = score(bar(note('C')));
  assert.throws(()=>joinMovementXml(one,score(bar(note('D')),'Q',7)),/matching parts/);
  assert.throws(()=>joinMovementXml(score(bar(note('C'))+bar(note('D'),'2'),'P',1,bar(note('E'))),
    score(bar(note('F')),'P',1,bar(note('G')))),/missing measures/);
  const incoming = score(bar('<link xlink:href="#C"/>'+note('E'))).replace('<part-list>','<credit id="C"/><part-list>');
  assert.throws(()=>joinMovementXml(one,incoming),/references/);
});

test('the first visit uses the default tempo and dynamics and the second visit uses its own changes', async () => {
  const left = score(bar('<sound tempo="60" dynamics="50"/>'+note('C')));
  const right = score(bar('<sound tempo="90" dynamics="100" time-only="2"/><bookmark id="entry"/>'+note('D')+
    '<barline><repeat direction="backward"/></barline>'));
  const {xml} = joinMovementXml(left,right), doc = parseMusicXml(xml);
  assert.equal(bookmarkTarget(doc.getElementsByTagName('bookmark')[0]!),indexMusicXml(doc).notes.get('D')!.element);
  const played = await playback(xml);
  assert.deepEqual(played.flatMap(({beat,event:e})=>e.type==='setTempo' && beat>0 ? [[beat,e.microsecondsPerBeat]]:[]),
    [[1,500000],[2,666667]]);
  assert.deepEqual(played.flatMap(({event:e})=>e.type==='noteOn'?[e.velocity]:[]),[45,80,90]);
});

test('two scores using different native pitch views retain both written and sounding pitches', async () => {
  const transpose = '<diatonic>-1</diatonic><chromatic>-2</chromatic>';
  const written = score(bar('<attributes><transpose>'+transpose+'</transpose></attributes>'+note('D')),'P',72)
    .replace('Piano','Clarinet A').replace('Grand','Clarinet');
  const concert = score(bar('<attributes><for-part><part-transpose>'+transpose+'</part-transpose></for-part></attributes>'+note('C')),'Q',72)
    .replace('<part-list>','<defaults><concert-score/></defaults><part-list>').replace('Piano','Clarinet B').replace('Grand','Clarinet');
  for (const [a,b] of [[written,concert],[concert,written]] as const) {
    const {xml} = joinMovementXml(a,b);
    const steps = (mode: 'written'|'concert') => indexMusicXml(parseMusicXml(projectPitchXml(xml,mode))).view.notes.map(n=>n.pitch?.step);
    assert.deepEqual(steps('written'),['D','D']);
    assert.deepEqual(steps('concert'),['C','C']);
    assert.deepEqual((await playback(xml)).flatMap(({event:e})=>e.type==='noteOn'?[e.noteNumber]:[]),[60,60]);
  }
});

test('repeated joins keep named returns, D.C. and terminal Fine local to each movement', async () => {
  const start = score(bar('<sound segno="A"/>'+note('C')+'<sound dalsegno="A"/>'));
  const next = score(bar('<sound segno="A"/>'+note('D')+'<sound dalsegno="A"/>')+bar(note('E')+'<sound fine="yes"/>','2'));
  const end = score(bar(note('F')+'<sound dacapo="yes"/>'));
  const played = await playback(joinMovementXml(joinMovementXml(start,next).xml,end).xml);
  assert.deepEqual(played.flatMap(({event:e})=>e.type==='noteOn'?[e.noteNumber]:[]),[60,60,62,62,64,65,65]);
  assert.throws(()=>joinMovementXml(score(bar(note('C')+'<sound fine="yes"/>')+bar(note('D'))),end),/playback route/);
  assert.throws(()=>joinMovementXml(score(bar(note('C')+'<sound tempo="60"/>')),end),/conflicting tempos/);
});
