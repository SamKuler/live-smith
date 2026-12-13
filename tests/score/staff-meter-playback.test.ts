import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { effectiveScoreDeclaration } from '../../src/score/declaration-index.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { endTrack, event, meta, midiBytes } from '../attachments/support/midi-test-helpers.js';

const upper = {
  type: 'set-time-signature' as const, scope: 'staff' as const, staff: 1,
  partId: 'P1', measureIndex: 0, offset: '0', groups: [{ beats: 5, beatType: 8 }],
};

const imported = importScoreDocument(`<score-partwise>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1"><attributes>
      <time id="opening" number="1"><beats>3</beats><beat-type>4</beat-type></time>
      <staves>2</staves>
    </attributes></measure>
    <measure number="2"/>
    <measure number="3"><note><pitch><step>C</step><octave>3</octave></pitch><duration>3</duration><staff>2</staff></note></measure>
  </part></score-partwise>`);

for (const command of [
  { ...upper, declarationId: 'opening' },
  { type: 'move-declaration' as const, declarationId: 'opening', position: { partId: 'P1', staff: 2, measureIndex: 1, offset: '1/2' } },
  { type: 'delete-declaration' as const, declarationId: 'opening' },
]) {
  test(`${command.type} preserves the imported first staff's 3/4 clock through empty bars and MusicXML reopen`, async () => {
    const editor = await createScoreEditor(imported);
    const { document } = await editor.apply([command], 0);
    const reopened = importScoreDocument(document.xml);
    const view = inspectScoreDocument(reopened);
    const local = view.declarations.find(d => d.id === 'opening');
    if (command.type === 'delete-declaration') assert.equal(local, undefined);
    else if (command.type === 'move-declaration') assert.deepEqual([local?.staff, local?.measureIndex, local?.offset], [2, 1, '1/2']);
    else assert.deepEqual(local?.value, { groups: upper.groups });
    assert.deepEqual(view.parts[0]!.measures.map(m => [m.at, m.duration]), [['0', '3'], ['3', '3'], ['6', '3']]);
    const midi = parseMidi(await exportScoreMidi(reopened));
    const events = midi.tracks.flatMap(track => {
      let tick = 0;
      return track.flatMap<(number | string)[]>(event => {
        tick += event.deltaTime;
        const beat = tick / midi.header.ticksPerBeat!;
        if (event.type === 'timeSignature') return [[event.type, beat, event.numerator, event.denominator]];
        if (event.type === 'noteOn' || event.type === 'noteOff') return [[event.type, beat, event.noteNumber]];
        return [];
      });
    });
    assert.deepEqual(events, [['timeSignature', 0, 3, 4], ['noteOn', 6, 48], ['noteOff', 9, 48]]);
  });
}

test('simultaneous staff meters leave the recorded meter changes, click settings and off-grid notes intact', async () => {
  const bytes = midiBytes({ tracks: [[
    ...meta(0, 0x58, [6, 3, 36, 10]), ...event(17, 0x90, 60, 81), ...event(471, 0x80, 60, 28),
    ...meta(952, 0x58, [3, 2, 24, 8]), ...event(22, 0x90, 48, 97), ...event(450, 0x80, 48, 31), ...endTrack(968),
  ]] });
  const { document: recording } = await importMidiScore(bytes, { title: 'Keys', grid: '1/16' });
  const editor = await createScoreEditor(recording);
  const lower = { ...upper, staff: 2, groups: [{ beats: 7, beatType: 8 }] };
  const { document } = await editor.apply([upper, lower], 0);
  const { declarations } = inspectScoreDocument(document);
  for (const edit of [upper, lower]) {
    assert.deepEqual(effectiveScoreDeclaration(declarations, 'time-signature', edit)?.value?.groups, edit.groups);
  }
  assert.deepEqual(document.bindings, recording.bindings);
  assert.deepEqual(parseMidi(await exportScoreMidi(document)), parseMidi(bytes));
});

test('a fractional staff meter position keeps projected rest padding outside the recorded Clip end', async () => {
  const { document: clip } = await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }], {
    title: 'Keys', sourceEndBeat: 5,
  });
  const editor = await createScoreEditor(clip);
  const { document } = await editor.apply([{ ...upper, measureIndex: 1, offset: '1/5' }], 0);
  const midi = parseMidi(await exportScoreMidi(projectFromLeaf(document)));
  const lastTick = Math.max(...midi.tracks.map(track => track.reduce((tick, e) => tick + e.deltaTime, 0)));
  assert.equal(lastTick / midi.header.ticksPerBeat!, 5);
});
