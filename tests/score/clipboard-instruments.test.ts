import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { inspectScoreClipboard } from '../../src/score/clipboard-inspect.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';

const attributes = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const pitch = (id: string, step: string, instrument = '') => `<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration>${instrument}<voice>1</voice><type>quarter</type></note>`;
const midiPrograms = async (document: Parameters<typeof exportScoreMidi>[0]) => parseMidi(await exportScoreMidi(document)).tracks.flatMap(track => {
  const programs = new Map<number, number>();
  return track.flatMap(event => {
    if (event.type === 'programChange') programs.set(event.channel, event.programNumber);
    return event.type === 'noteOn' && event.velocity > 0 ? [{ pitch: event.noteNumber, program: programs.get(event.channel) ?? 0 }] : [];
  });
});
const sourceInstrument = '<score-instrument id="g"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="g"><midi-channel>4</midi-channel><midi-program>25</midi-program></midi-instrument>';

for (const declared of [false, true]) test(`a target with ${declared ? 'one' : 'no'} instrument declaration keeps existing playback after a guitar paste`, async () => {
  const source = await createScoreEditor(importScoreDocument(`<score-partwise><part-list><score-part id="G"><part-name>Guitar</part-name>${sourceInstrument}</score-part></part-list><part id="G"><measure>${attributes}${pitch('g1', 'E', '<instrument id="g"/>')}</measure></part></score-partwise>`));
  const target = await createScoreEditor(importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name>${declared ? '<score-instrument id="p"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="p"><midi-program>1</midi-program></midi-instrument>' : ''}</score-part></part-list><part id="P"><measure>${attributes}${pitch('old', 'C')}<note id="rest"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/></note></measure></part></score-partwise>`));
  assert.deepEqual(await midiPrograms(target.snapshot()), [{ pitch: 60, program: 0 }]);
  const text = source.prepareClipboard(['g1'], 'g1', 0).text, position = { partId: 'P', measureIndex: 0, offset: '1', voice: '1', staff: 1 };
  assert.equal(inspectScoreClipboard(target.snapshot(), text, position).lanes[0]!.instrumentRequired, false);
  const result = await target.pasteClipboard(text, position, undefined, 0);
  assert.deepEqual(await midiPrograms(result.document), [{ pitch: 60, program: 0 }, { pitch: 64, program: 24 }]);
});

for (const override of [false, true]) test(`all lanes share a prepared destination instrument context${override ? ' with explicit override' : ''}`, async () => {
  const source = await createScoreEditor(importScoreDocument(`<score-partwise><part-list><score-part id="A"><part-name>A</part-name>${sourceInstrument}</score-part><score-part id="B"><part-name>B</part-name></score-part></part-list><part id="A"><measure>${attributes}${pitch('a-note', 'E', '<instrument id="g"/>')}</measure></part><part id="B"><measure>${attributes}${pitch('b-note', 'C')}</measure></part></score-partwise>`));
  const target = await createScoreEditor(importScoreDocument(`<score-partwise><part-list><score-part id="D"><part-name>D</part-name><score-instrument id="d"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="d"><midi-program>1</midi-program></midi-instrument></score-part></part-list><part id="D"><measure>${attributes}<note id="rest"><rest/><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`));
  const text = source.prepareClipboard(['a-note', 'b-note'], 'a-note', 0).text, position = { partId: 'D', measureIndex: 0, offset: '0', voice: '1', staff: 1 };
  const initial = inspectScoreClipboard(target.snapshot(), text, position);
  const lanes = initial.lanes.map((lane, index) => ({ lane: lane.id, to: { partId: 'D', voice: String(index + 1), staff: 1, ...(override && index === 0 ? { instrumentId: 'd' } : {}) } }));
  const inspected = inspectScoreClipboard(target.snapshot(), text, position, lanes);
  assert.deepEqual(inspected.lanes.map(lane => lane.instrumentRequired), [false, false]);
  const result = await target.pasteClipboard(text, position, lanes, 0);
  const notes = await midiPrograms(result.document);
  assert.equal(notes.find(note => note.pitch === 60)!.program, 0);
  assert.equal(notes.find(note => note.pitch === 64)!.program, override ? 0 : 24);
});
