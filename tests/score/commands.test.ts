import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';

test('admitted command batches edit a score and own their complete input values', () => {
  const editor = createScoreEditor(createScoreDocument({ title: 'Input', parts: [{ id: 'P1', name: 'Piano', clef: 'treble' }], meter: { beats: 4, beatType: 4 }, measures: 1 }));
  const noteId = inspectScoreDocument(editor.snapshot()).notes[0]!.id;
  const request = [{ type: 'set-pitch', noteId, pitch: { step: 'C', octave: 4 } }];
  const accepted = parseScoreEdits(request); request[0]!.pitch.octave = 7;
  editor.apply(accepted, 0);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes[0]!.midiPitch, 60);
});

test('command admission rejects authority fields and malformed music values before editing', () => {
  for (const input of [
    [{ type: 'delete-note', noteId: 'note', approved: true }],
    [{ type: 'set-pitch', noteId: 'note', pitch: { step: 'H', octave: 4 } }],
    [{ type: 'set-tab', noteId: 'note', string: 0, fret: 5 }],
    [{ type: 'set-articulation', noteId: 'note', articulation: 'execute-code', enabled: true }],
    [{ type: 'set-pitch', noteId: 'note', pitch: { step: 'C', octave: 4, alter: Infinity } }],
    [], { edits: [] },
  ]) assert.throws(() => parseScoreEdits(input), /valid score edit/);
});
