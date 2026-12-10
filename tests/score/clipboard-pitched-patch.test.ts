import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { inspectScoreClipboard } from '../../src/score/clipboard-inspect.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { routedPitchedXml } from './support/pitched-instrument-input.js';

const target = {partId:'D',staff:1,voice:'1',measureIndex:0,offset:'0'};
const empty = (part = '') => importScoreDocument(`<score-partwise><part-list>
  <score-part id="D"><part-name>Destination</part-name>${part}</score-part></part-list>
  <part id="D"><measure><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
  <note><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`);
const keys = '<score-instrument id="keys"><instrument-name>Piano</instrument-name></score-instrument>' +
  '<midi-instrument id="keys"><midi-channel>2</midi-channel><midi-program>1</midi-program></midi-instrument>';

async function attacks(document: ScoreDocument) {
  const file = parseMidi(await exportScoreMidi(document));
  return file.tracks.flatMap(track => {
    const state = new Map<number, {high:number; low:number; program:number; bank:number}>();
    return track.flatMap(event => {
      if (!('channel' in event)) return [];
      const route = state.get(event.channel) ?? {high:0,low:0,program:0,bank:0};
      state.set(event.channel,route);
      if (event.type === 'controller' && event.controllerType === 0) route.high = event.value;
      if (event.type === 'controller' && event.controllerType === 32) route.low = event.value;
      if (event.type === 'programChange') {
        route.program = event.programNumber;
        route.bank = route.high * 128 + route.low;
      }
      return event.type === 'noteOn' ? [[event.noteNumber,event.channel,route.bank,route.program]] : [];
    });
  });
}

test('pasting a later flute attack retains the sounding program unless the receiving instrument is chosen', async () => {
  const source = await createScoreEditor(importScoreDocument(routedPitchedXml));
  const {text} = source.prepareClipboard(['fl-two'],'fl-two',0);
  const dest = await createScoreEditor(empty());
  const pasted = await dest.pasteClipboard(text,target,undefined,0);
  assert.deepEqual(await attacks(pasted.document),[[65,1,129,74]]);
  const piano = await createScoreEditor(empty(keys));
  const lane = inspectScoreClipboard(piano.snapshot(),text,target).anchorLane;
  const mapped = await piano.pasteClipboard(text,target,[{lane,to:{...target,instrumentId:'keys'}}],0);
  assert.deepEqual(await attacks(mapped.document),[[65,1,0,0]]);
  assert.equal(inspectScoreDocument(mapped.document).parts[0]!.pitchedInstruments?.length,1);
});

const melody = (elements: string) => importScoreDocument(`<score-partwise><part-list>
  <score-part id="P"><part-name>Lead</part-name><score-instrument id="lead"><instrument-name>Lead</instrument-name></score-instrument>
  <midi-instrument id="lead"><midi-channel>2</midi-channel><midi-bank>130</midi-bank><midi-program>74</midi-program></midi-instrument>
  </score-part></part-list><part id="P"><measure><attributes><divisions>1</divisions>
  <time><beats>4</beats><beat-type>4</beat-type></time></attributes>${elements}</measure></part></score-partwise>`);
const note = (step:string) => `<note id="${step}"><pitch><step>${step}</step><octave>4</octave></pitch>
  <duration>1</duration><instrument id="lead"/><voice>1</voice><type>quarter</type></note>`;
const change = (fields:string) => `<sound><midi-instrument id="lead">${fields}</midi-instrument></sound>`;

test('a copied passage keeps the active bank until Program Change and separates successive sounds sharing one channel', async () => {
  const source = await createScoreEditor(melody(note('C') + change('<midi-bank>260</midi-bank>') + note('D') +
    change('<midi-program>75</midi-program>') + note('E')));
  const text = source.prepareClipboard(['C','D','E'],'C',0).text;
  const destination = await createScoreEditor(empty());
  const pasted = await destination.pasteClipboard(text,target,undefined,0);
  const notes = await attacks(pasted.document);
  assert.deepEqual(notes.map(([pitch,,bank,program])=>[pitch,bank,program]),[[60,129,73],[62,129,73],[64,259,74]]);
  assert.equal(notes[0]![1],notes[1]![1]);
  assert.notEqual(notes[0]![1],notes[2]![1]);
});

test('importing a patch on an occupied channel keeps the original note and its instrument intact', async () => {
  const source = await createScoreEditor(importScoreDocument(routedPitchedXml));
  const original = empty(keys);
  const dest = await createScoreEditor(original);
  await dest.apply([{type:'insert-event',position:target,duration:{value:'quarter',dots:0},
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4},instrumentId:'keys'}]}}],0);
  const before = await attacks(dest.snapshot());
  const pasted = await dest.pasteClipboard(source.prepareClipboard(['fl-two'],'fl-two',0).text,{...target,offset:'1'},undefined,1);
  const after = await attacks(pasted.document);
  assert.deepEqual(after[0],before[0]);
  assert.deepEqual(after[1], [65,0,129,74]);
  assert.deepEqual(await attacks(await dest.undo(2)),before);
});

test('a sole implicit instrument follows its written channel change through the passage library',async () => {
  const {captureScorePassage} = await import('../../src/score/clipboard-fragment.js');
  const source = melody(change('<midi-channel>6</midi-channel><midi-program>80</midi-program>') + note('G').replace('<instrument id="lead"/>',''));
  const passage = captureScorePassage(source,['G'],'G');
  const editor = await createScoreEditor(empty());
  const {document} = await editor.pasteClipboard(passage.text,target,undefined,0);
  assert.deepEqual(await attacks(document),[[67,5,129,79]]);
});

test('a single written attack with incompatible program changes across repeat passes cannot be flattened',async () => {
  const score = melody('<barline location="left"><repeat direction="forward"/></barline>' +
    change('<midi-program>80</midi-program>').replace('<sound>', '<sound time-only="2">') + note('F') +
    '<barline location="right"><repeat direction="backward"/></barline>');
  const editor = await createScoreEditor(score);
  assert.deepEqual(await attacks(score),[[65,1,129,73],[65,1,129,79]]);
  assert.throws(()=>editor.prepareClipboard(['F'],'F',0),{code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(),score);
});

test('a channel change carries the active program bank instead of a later pending selection',async () => {
  const source = await createScoreEditor(melody(change('<midi-bank>260</midi-bank>') +
    change('<midi-channel>6</midi-channel>') + note('F')));
  const {text} = source.prepareClipboard(['F'],'F',0);
  const dest = await createScoreEditor(empty());
  const {document} = await dest.pasteClipboard(text,target,undefined,0);
  assert.deepEqual(await attacks(source.snapshot()),[[65,5,129,73]]);
  assert.deepEqual(await attacks(document),await attacks(source.snapshot()));
});

test('repeated copies of one static program can share its original receiver', async () => {
  const source = await createScoreEditor(importScoreDocument(routedPitchedXml));
  const {text} = source.prepareClipboard(['fl-two'],'fl-two',0);
  const dest = await createScoreEditor(empty());
  await dest.pasteClipboard(text,target,undefined,0);
  const second = await dest.pasteClipboard(text,{...target,offset:'1'},undefined,1);
  assert.deepEqual(await attacks(second.document),[[65,1,129,74],[65,1,129,74]]);
});

test('a notation-only instrument can be copied together with a sounding instrument change',async () => {
  const source = melody(note('C').replace('id="lead"','id="written"') + change('<midi-program>75</midi-program>') + note('E'));
  source.xml = source.xml.replace('<midi-instrument id="lead">','<score-instrument id="written"><instrument-name>Other</instrument-name></score-instrument><midi-instrument id="lead">');
  const {text} = (await createScoreEditor(source)).prepareClipboard(['C','E'],'C',0);
  const destination = await createScoreEditor(empty());
  const {document} = await destination.pasteClipboard(text,target,undefined,0);
  assert.deepEqual((await attacks(document)).map(([pitch,,bank,program])=>[pitch,bank,program]),[[60,0,0],[64,129,74]]);
});
