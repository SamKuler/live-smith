import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { instrumentChangeAt, supportsInstrumentChanges } from '../../src/score/instrument-change-read.js';
import { projectPitchXml } from '../../src/score/layout-pitch.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import type { ScoreDocument, ScoreInstrumentChange } from '../../src/score/types.js';
import { child, childText, parseMusicXml } from '../../src/score/xml.js';
import { twoNotePhrase } from './support/musicxml.js';

const position = (offset: string, measureIndex = 0) => ({ partId: 'P', measureIndex, offset, staff: 1 });
const change = (presetId: ScoreInstrumentChange['presetId'], offset: string, measureIndex = 0): ScoreInstrumentChange =>
  ({ type: 'set-instrument-change', position: position(offset, measureIndex), presetId });

const note = (id: string, step = 'C') => '<note id="' + id + '"><pitch><step>' + step + '</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>';
const flute = '<score-instrument id="I"><instrument-name>Flute</instrument-name><instrument-sound>wind.flutes.flute</instrument-sound></score-instrument>' +
  '<midi-instrument id="I"><midi-channel>4</midi-channel><midi-program>74</midi-program><volume>80</volume></midi-instrument>';
const harmony = '<harmony><root><root-step>C</root-step></root><kind>major</kind><bass><bass-step>G</bass-step></bass></harmony>';
function phrase(other = '') {
  return importScoreDocument('<score-partwise xmlns:v="urn:vendor"><part-list><score-part id="P"><part-name>Flute</part-name>' +
    flute + '</score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key>' +
    '<clef><sign>G</sign><line>2</line></clef></attributes>' + note('a') + other + harmony + note('b') +
    '<backup><duration>2</duration></backup><forward><duration>1</duration></forward>' + note('c','F').replace('<voice>1', '<voice>2') +
    '</measure><measure number="2"><attributes><key id="key2" v:color="blue"><cancel>0</cancel><fifths>-1</fifths><mode>minor</mode></key></attributes>' +
    note('d') + note('e') + '</measure></part></score-partwise>');
}
async function performance(score: ScoreDocument) {
  const midi = parseMidi(await exportScoreMidi(score));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap(event => {
      tick += event.deltaTime;
      return event.type === 'noteOn' || event.type === 'programChange' ?
        [[tick / midi.header.ticksPerBeat!, event.channel, event.type, event.type === 'noteOn' ? event.noteNumber : event.programNumber]] : [];
    });
  });
}

test('changing a flute to clarinet and horn preserves sounding pitches, shared voices, chord spelling and original MIDI channel', async () => {
  const score = phrase();
  const editor = await createScoreEditor(score);
  const edited = (await editor.apply([change('horn-f','1',1), {...change('clarinet-bb','1'),label:'换降 B 单簧管'}], 0)).document;
  const index = indexScoreView(edited);
  assert.deepEqual(instrumentChangeAt(index, position('1')), { presetId: 'clarinet-bb', label: '换降 B 单簧管' });
  assert.equal(instrumentChangeAt(index, position('0',1)), undefined);
  assert.deepEqual([...index.notes.values()].map(note => [note.view.id, note.view.pitch, note.transpose]), [
    ['a',{step:'C',octave:4},0], ['b',{step:'D',octave:4},-2], ['c',{step:'G',octave:4},-2],
    ['d',{step:'D',octave:4},-2], ['e',{step:'G',octave:4},-7],
  ]);
  const concert = indexScoreView({ xml: projectPitchXml(edited.xml, 'concert') });
  assert.deepEqual(concert.view.notes, indexScoreView(score).view.notes);
  assert.deepEqual(concert.view.annotations.find(item => item.kind === 'harmony'), indexScoreView(score).view.annotations[0]);
  const chord = index.view.annotations.find(item => item.kind === 'harmony')!.chords[0]!;
  assert.deepEqual([chord.root?.step, chord.bass?.step], ['D','A']);
  const signature = parseMusicXml(edited.xml).getElementById('key2')!;
  assert.deepEqual([childText(signature,'cancel'),childText(signature,'fifths'),signature.getAttribute('v:color')], ['2','1','blue']);
  assert.deepEqual(index.view.declarations.filter(value => value.kind === 'key-signature').map(entry => entry.value?.fifths), [0,2,1,0]);
  const events = await performance(edited);
  assert.deepEqual(events.filter(event => event[2] === 'noteOn'), (await performance(score)).filter(event => event[2] === 'noteOn'));
  assert.deepEqual(events.filter(event => event[2] === 'programChange'), [[0,3,'programChange',73],[1,3,'programChange',71],[3,3,'programChange',60]]);
  const replaced = (await editor.apply([change('viola','1')],1)).document;
  assert.deepEqual([...indexScoreView(replaced).notes.values()].map(note => note.clef), ['G','C','C','C','G']);
  const cleared = (await editor.apply([change(null,'1')],2)).document;
  assert.deepEqual((await performance(cleared)).filter(event => event[2] === 'programChange'), [[0,3,'programChange',73],[3,3,'programChange',60]]);
  assert.equal((await editor.undo(3)).xml, replaced.xml);
  assert.equal((await editor.redo(4)).xml, cleared.xml);
  const restored = (await editor.apply([change(null,'1',1)],5)).document;
  assert.equal(restored.xml,score.xml);
});

test('octave and compound changes preserve attacks and remain editable after a concert and written MusicXML round trip', async () => {
  const score = phrase(), editor = await createScoreEditor(score);
  const edited = (await editor.apply([change('piccolo','1'), change('baritone-saxophone','0',1), change('double-bass','1',1)],0)).document;
  const intervals = parseMusicXml(edited.xml).getElementsByTagName('transpose');
  assert.deepEqual(Array.from(intervals, field => ['diatonic','chromatic','octave-change'].map(key => childText(field,key))),
    [['0','0','1'],['-5','-9','-1'],['0','0','-1']]);
  const concert = importScoreDocument(projectPitchXml(edited.xml,'concert'));
  const part = importScoreDocument(projectPitchXml(concert.xml,'written'));
  const pitches = (doc: ScoreDocument) => indexScoreView(doc).view.notes.map(n => [n.pitch?.step,n.pitch?.octave,n.midiPitch]);
  assert.deepEqual(pitches(part), [['C',4,60],['C',3,60],['F',3,65],['A',5,60],['C',5,60]]);
  assert.deepEqual(pitches(concert), [['C',4,60],['C',3,60],['F',3,65],['C',4,60],['C',5,60]]);
  const events = await performance(part);
  assert.deepEqual(events.filter(e => e[2] === 'programChange'),
    [[0,3,'programChange',73],[1,3,'programChange',72],[2,3,'programChange',67],[3,3,'programChange',43]]);
  assert.deepEqual(events.filter(e => e[2] === 'noteOn'), (await performance(score)).filter(e => e[2] === 'noteOn'));
  assert.deepEqual(await performance(concert), events);
  const reopened = await createScoreEditor(part);
  const revised = (await reopened.apply([change('bass-clarinet-bb','1'),change(null,'1',1)],0)).document;
  assert.deepEqual(pitches(revised), [['C',4,60],['D',5,60],['G',5,65],['A',5,60],['A',5,60]]);
  assert.equal(instrumentChangeAt(indexScoreView(revised),position('1'))?.presetId,'bass-clarinet-bb');
  const nativeConcert = await createScoreEditor(concert);
  const updated = (await nativeConcert.apply([change('bass-clarinet-bb','1'),change(null,'1',1)],0)).document;
  assert.deepEqual(pitches(importScoreDocument(projectPitchXml(updated.xml,'written'))), pitches(revised));
  assert.deepEqual(await performance(updated),await performance(revised));
});

test('concert sources retain octave notation at the downbeat and reset it at a later instrument change', async () => {
  const written = await createScoreEditor(phrase());
  const original = (await written.apply([change('trumpet-bb','0',1)],0)).document;
  const source = importScoreDocument(projectPitchXml(original.xml,'concert'));
  const editor = await createScoreEditor(source);
  const notes = (doc: ScoreDocument) => indexScoreView(doc).view.notes.map(n => [n.pitch?.octave,n.midiPitch]);
  const first = (await editor.apply([change('piccolo','0')],0)).document;
  assert.deepEqual(notes(first),[[3,60],[3,60],[3,65],[4,60],[4,60]]);
  const second = (await editor.apply([change('double-bass','1')],1)).document;
  assert.deepEqual(notes(second),[[3,60],[5,60],[5,65],[4,60],[4,60]]);
  const third = (await editor.apply([change('tenor-saxophone','0')],2)).document;
  assert.deepEqual(notes(third),[[4,60],[5,60],[5,65],[4,60],[4,60]]);
  const cleared = (await editor.apply([change(null,'1'),change(null,'0')],3)).document;
  assert.deepEqual(notes(cleared),notes(source));
  assert.deepEqual(await performance(cleared),await performance(source));
});

test('an opening change preserves the original written clef and transposition underneath it', async () => {
  const initial = '<for-part><part-clef><sign>F</sign><line>4</line></part-clef><part-transpose>' +
    '<diatonic>-1</diatonic><chromatic>-2</chromatic></part-transpose></for-part>';
  const source = importScoreDocument(projectPitchXml(phrase().xml,'concert').replace('</attributes>',initial + '</attributes>'));
  const edited = (await (await createScoreEditor(source)).apply([change('piccolo','0')],0)).document;
  const reopened = await createScoreEditor(importScoreDocument(projectPitchXml(edited.xml,'written')));
  const cleared = (await reopened.apply([change(null,'0')],0)).document;
  const note = indexScoreView(cleared).notes.get('a')!;
  assert.deepEqual([note.clef,note.view.pitch,note.view.midiPitch],['F',{step:'D',octave:4},60]);
});

test('an implicit route accepts a fractional change and drops the generated instrument pair on clear', async () => {
  const score = importScoreDocument(twoNotePhrase), editor = await createScoreEditor(score);
  assert.ok(supportsInstrumentChanges(indexScoreView(score),'P'));
  const edited = (await editor.apply([change('cello','1/2')],0)).document;
  assert.deepEqual(await performance(edited), [
    [0,0,'programChange',0],[0,0,'noteOn',60],[0.5,0,'programChange',42],[0.5,0,'noteOn',62],
  ]);
  const xml = parseMusicXml(edited.xml), instrument = xml.getElementsByTagName('score-instrument')[0]!;
  assert.equal(xml.getElementsByTagName('instrument-change')[0]!.getAttribute('id'),instrument.getAttribute('id'));
  assert.equal(childText(instrument, 'instrument-name'), 'Cello');
  const restored = (await editor.apply([change(null,'0.5')],1)).document;
  assert.equal(restored.xml,score.xml);
});

test('a concert source retains concert notation and a portable written part supports changing the instrument again', async () => {
  const score = importScoreDocument(projectPitchXml(phrase().xml, 'concert')), editor = await createScoreEditor(score);
  const edited = (await editor.apply([change('clarinet-bb','1')],0)).document;
  assert.deepEqual(indexScoreView(edited).view.notes,indexScoreView(score).view.notes);
  const part = importScoreDocument(projectPitchXml(edited.xml, 'written'));
  const written = indexScoreView(part);
  assert.equal(written.notes.get('b')!.view.pitch?.step,'D');
  assert.equal(written.notes.get('b')!.transpose,-2);
  assert.equal(instrumentChangeAt(written,position('1'))?.presetId,'clarinet-bb');
  const reopened = await createScoreEditor(part);
  const changed = (await reopened.apply([change('horn-f','1')],0)).document;
  assert.equal(indexScoreView(changed).notes.get('b')!.view.pitch?.step,'G');
  const concert = await createScoreEditor(importScoreDocument(projectPitchXml(changed.xml,'concert')));
  const restored = (await concert.apply([change(null,'1')],0)).document;
  assert.equal(child(parseMusicXml(restored.xml).getElementsByTagName('measure')[0]!, 'direction'), undefined);
  assert.deepEqual(await performance(restored), await performance(score));
});

test('a GM switch on an imported performance explicitly selects bank zero and preserves the original patch and attacks', async () => {
  const track: MidiEvent[] = [
    {type:'controller',channel:2,controllerType:0,value:2,deltaTime:0},
    {type:'controller',channel:2,controllerType:32,value:4,deltaTime:0},
    {type:'programChange',channel:2,programNumber:73,deltaTime:0},
    {type:'noteOn',channel:2,noteNumber:60,deltaTime:0,velocity:79},
    {type:'noteOff',channel:2,noteNumber:60,deltaTime:480,velocity:75},
    {type:'noteOn',channel:2,noteNumber:62,deltaTime:0,velocity:89},
    {type:'noteOff',channel:2,noteNumber:62,deltaTime:480,velocity:70},
    {type:'endOfTrack',deltaTime:0},
  ];
  const input = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[track]}));
  const score = (await importMidiScore(input, { title:'MIDI take', grid:'1/16' })).document;
  const editor = await createScoreEditor(score);
  const edit = {...change('clarinet-bb','1'), position:{...position('1'), partId:'P1'}};
  const edited = (await editor.apply([edit],0)).document;
  const midi = parseMidi(await exportScoreMidi(edited));
  const attacks = midi.tracks.flatMap(events => {
    let msb = 0, lsb = 0, program = 0;
    return events.flatMap(event => {
      if (event.type === 'controller' && event.controllerType === 0) msb = event.value;
      if (event.type === 'controller' && event.controllerType === 32) lsb = event.value;
      if (event.type === 'programChange') program = event.programNumber;
      return event.type === 'noteOn' ? [[event.channel,msb,lsb,program,event.noteNumber,event.velocity]] : [];
    });
  });
  assert.deepEqual(attacks, [[2,2,4,73,60,79],[2,0,0,71,62,89]]);
  assert.deepEqual(edited.bindings,score.bindings);
  assert.deepEqual(edited.groups,score.groups);
});

test('a change on the downbeat keeps the preceding bar’s trailing grace and harmony in their native interval', async () => {
  const score = importScoreDocument(phrase().xml.replace('</measure>', harmony +
    '<note id="grace"><grace steal-time-previous="20"/><pitch><step>F</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note></measure>'));
  const editor = await createScoreEditor(score);
  const result = (await editor.apply([change('clarinet-bb','0',1)],0)).document;
  const index = indexScoreView(result);
  assert.deepEqual(index.notes.get('grace')!.view.pitch,{step:'F',octave:4});
  assert.equal(index.notes.get('d')!.view.pitch?.step,'D');
  assert.deepEqual(index.view.annotations.filter(view => view.kind !== 'words'),indexScoreView(score).view.annotations);
  assert.deepEqual((await performance(result)).filter(event => event[2] === 'noteOn'), (await performance(score)).filter(event => event[2] === 'noteOn'));
});

test('generated bindings survive indentation and retain their IDs, while extended fields stay under their author’s control', async () => {
  const editor = await createScoreEditor(phrase());
  const edited = (await editor.apply([change('clarinet-bb','1')],0)).document;
  const marker = indexScoreView(edited).view.annotations.find(item => item.kind === 'words')!;
  assert.deepEqual(marker.editableFields, []);
  const formatted = await createScoreEditor(importScoreDocument(edited.xml.replaceAll('><','>\n  <')));
  const replacement = (await formatted.apply([change('horn-f','1')],0)).document;
  assert.equal(indexScoreView(replacement).view.annotations.find(item => item.kind === 'words')?.id, marker.id);
  await formatted.apply([change(null,'1')],1);
  for (const xml of [edited.xml.replace('<sound>', '<sound dynamics="25">'), edited.xml.replace('</words>','<v:credit>Editor</v:credit></words>')]) {
    const extended = importScoreDocument(xml), modified = await createScoreEditor(extended);
    await assert.rejects(modified.apply([change(null,'1')],0), /additional MusicXML/);
    await assert.rejects(modified.apply([change('viola','1')],0), /additional MusicXML/);
    assert.deepEqual(modified.snapshot(),extended);
  }
});

test('overlapping imported patches, lost key placements and custom harmony labels roll back the complete edit', async () => {
  const original = phrase().xml;
  for (const score of [
    phrase('<sound><midi-instrument id="I"><midi-program>34</midi-program></midi-instrument></sound>'),
    importScoreDocument(original.replace('<fifths>-1</fifths><mode>minor</mode>', '<fifths>-2</fifths><key-octave number="1">3</key-octave>')),
    importScoreDocument(original.replace('<step>F</step>', '<step>E</step>').replace('<voice>2</voice>', '<voice>2</voice><accidental smufl="accidentalNatural">natural</accidental>')),
    importScoreDocument(original.replace('<bass-step>G', '<bass-step text="Sol">G')),
  ]) {
    const editor = await createScoreEditor(score);
    await assert.rejects(editor.apply([change('clarinet-bb','1')],0), /conflicting instrument|additional MusicXML/);
    assert.deepEqual(editor.snapshot(),score);
  }
});

test('timed patches in a prior bar conflict at their performed beat, including direction and sound offsets', async () => {
  const patch = '<midi-instrument id="I"><midi-program>67</midi-program></midi-instrument>';
  const words = '<direction-type><words>Solo</words></direction-type>';
  const score = (control: string) => importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name>' +
    flute + '</score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
    control + note('a') + '</measure><measure number="2">' + note('b') + note('c') + note('d') + '</measure></part></score-partwise>');
  for (const control of [
    '<sound>' + patch + '<offset>2</offset></sound>',
    '<direction>' + words + '<offset sound="yes">2</offset><sound>' + patch + '</sound></direction>',
    '<direction>' + words + '<offset sound="yes">0</offset><sound>' + patch + '<offset>2</offset></sound></direction>',
  ]) {
    const original = score(control), editor = await createScoreEditor(original);
    assert.deepEqual((await performance(original)).filter(event => event[2] === 'programChange').at(-1), [2,3,'programChange',66]);
    await assert.rejects(editor.apply([change('clarinet-bb','0',1)],0), /conflicting instrument/);
    assert.deepEqual(editor.snapshot(), original);
  }
  const editor = await createScoreEditor(score('<direction>' + words + '<offset>2</offset><sound>' + patch + '</sound></direction>'));
  const edited = (await editor.apply([change('clarinet-bb','0',1)],0)).document;
  assert.deepEqual((await performance(edited)).filter(event => event[2] === 'programChange').at(-1), [1,3,'programChange',71]);
});
