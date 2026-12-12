import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectFromLeaf } from '../../src/score/project.js';
import type { ScoreDocument } from '../../src/score/types.js';

const split = { type: 'split-staves' as const, upperStaff: 1, lowerStaff: 2, splitPitch: 60, noteIds: ['middle'] };
const keys = (body: string, setup = '') => importScoreDocument(`<score-partwise version="4.0">
  <part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
  <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
    <staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>
    ${setup}</attributes>${body}</measure></part></score-partwise>`);
const head = (id: string, step: string, octave: number, chord = false, after = '') =>
  `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch>
    <duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff>${after}</note>`;
const chord = head('low', 'B', 3) + head('middle', 'C', 4, true) + head('top', 'E', 4, true);
const pitches = (doc: ScoreDocument) => inspectScoreDocument(doc).notes.filter(n => n.pitch);
async function attacks(doc: ScoreDocument) {
  return parseMidi(await exportScoreMidi(doc)).tracks.flatMap(track => track.flatMap(e =>
    e.type === 'noteOn' ? [[e.noteNumber, e.velocity, e.channel]] : [])).sort();
}

test('the sounding threshold and the destination transposition are independent of the pitch view', async () => {
  const original = keys(chord, '<transpose number="1"><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>');
  for (const pitchView of ['written', 'concert'] as const) {
    const editor = await createScoreEditor(original);
    const {document, selection, cursor} = await editor.apply(parseScoreEdits([{ ...split, lowerVoice: 'L', upperVoice: 'R' }]), 0, { pitchView });
    assert.deepEqual(pitches(document).map(n => [n.id, n.staff, n.voice, n.midiPitch, n.pitch!.step]).sort(), [
      ['low', 2, 'L', 57, 'A'], ['middle', 2, 'L', 58, 'B'], ['top', 1, 'R', 62, 'E'],
    ]);
    assert.deepEqual(new Set(selection), new Set(['low','middle','top']));
    assert.deepEqual(cursor, { partId: 'P', staff: 2, voice: 'L', measureIndex: 0, offset: '0' });
    assert.deepEqual(await attacks(document), await attacks(original));
    const merged = await editor.apply([{ type: 'merge-staves', noteIds: ['low','top'], staff: 1 }], 1, { pitchView });
    assert.deepEqual(pitches(merged.document).map(n => [n.id,n.pitch]).sort(), pitches(original).map(n => [n.id,n.pitch]).sort());
    assert.deepEqual(await attacks(merged.document), await attacks(original));
  }
});

test('a split cannot mute a phrase, detach a tie, change a custom accidental or enter a disappearing staff', async () => {
  const sustain = head('low', 'B', 3, false, '<notations><tied type="start"/></notations>').replace('<voice>', '<tie type="start"/><voice>') +
    head('end', 'B', 3).replace('<voice>', '<tie type="stop"/><voice>');
  for (const score of [
    keys(chord, '<staff-details number="2"><staff-type>ossia</staff-type></staff-details>'),
    keys(sustain),
    keys(chord.replace('<staff>1</staff>', '<accidental smufl="custom">natural</accidental><staff>1</staff>'),
      '<transpose number="2"><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>'),
    keys(head('low','B',3).replace('<duration>1', '<duration>2') +
      '<backup><duration>1</duration></backup><attributes><staves>1</staves></attributes>'),
  ]) {
    const editor = await createScoreEditor(score);
    await assert.rejects(editor.apply([{ ...split, lowerVoice:'L', noteIds:['low'] }],0), { code: 'invalid-edit' });
    assert.deepEqual(editor.snapshot(), score);
    assert.equal(editor.canUndo, false);
  }
});

test('staff-specific playback dynamics cannot cause a moved note to sound at a different velocity', async () => {
  const direction = '<direction><direction-type><dynamics><p/></dynamics></direction-type><staff>2</staff><sound dynamics="0"/></direction>';
  const doc = keys(direction + chord);
  const editor = await createScoreEditor(doc);
  const result = await editor.apply([split], 0);
  assert.deepEqual(await attacks(result.document), await attacks(doc));
  assert.deepEqual(await editor.undo(1), { ...doc, revision: 2 });
});

test('a filtered staff and a repeated occurrence require a source edit, which reaches each visit', async () => {
  const original = keys(chord);
  const layout = { id: 'treble', name: 'Upper', partIds: ['P'], partSelections: [{partId:'P',staves:[{staff:1}]}] };
  const editor = await createScoreEditor({...original,layouts:[layout]});
  await assert.rejects(editor.apply([split],0,{layoutId:layout.id}), {code:'invalid-edit'});
  assert.equal(editor.canUndo, false);
  const project = projectFromLeaf(original), occurrence = project.occurrences[0]!;
  project.occurrences.push({ ...occurrence, id:'encore', at:'4' });
  const owner = await createScoreOwnerEditor(project);
  const projectedId = inspectScoreDocument(owner.documentView()).notes.find(n=>n.midiPitch === 60)!.id;
  await assert.rejects(owner.apply([{...split, noteIds:[projectedId]}],0), {code:'invalid-edit'});
  await owner.apply([split],0,{sourceId:occurrence.sourceId});
  assert.deepEqual(inspectScoreDocument(owner.documentView()).notes.filter(n=>n.pitch).map(n=>[n.midiPitch,n.staff]).sort(),
    [[59,2],[59,2],[60,1],[60,1],[64,1],[64,1]]);
});

test('a voice marking follows its sole staff when the entire musical line moves', async () => {
  for (const [mark, sound] of [
    ['<words>dolce</words>', ''],
    ['<dynamics><p/></dynamics>', '<sound dynamics="50"/>'],
    ['<dynamics><p/></dynamics>', '<sound id="quiet" dynamics="48"/>'],
  ] as const) {
    const doc = keys(`<direction id="d"><direction-type>${mark}</direction-type><voice>1</voice><staff>1</staff>${sound}</direction>` +
      head('solo', 'G', 2) + '<note id="pad"><rest/><duration>3</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>');
    const editor = await createScoreEditor(doc);
    const result = await editor.apply([{ ...split, lowerVoice:'Left', noteIds:['solo'] }],0);
    const position = inspectScoreDocument(result.document).directions.find(d => d.id === 'd')!.position;
    assert.deepEqual([position.staff, position.voice, position.offset], [2,'Left','0']);
    assert.deepEqual(await attacks(result.document), await attacks(doc));
  }
});

test('a staff-local repeat sign cannot make a playable phrase unexportable', async () => {
  for (const symbol of ['beat-repeat','measure-repeat']) {
    const score = keys(chord, `<measure-style number="2"><${symbol} type="start">1</${symbol}></measure-style>`);
    const before = await attacks(score);
    const editor = await createScoreEditor(score);
    await assert.rejects(editor.apply([split],0), { code:'invalid-edit' });
    assert.deepEqual(await attacks(editor.snapshot()), before);
    assert.equal(editor.canUndo,false);
  }
});

test('staff distribution rejects malformed or ambiguous targets before applying a batch', async () => {
  for (const change of [{splitPitch: 0}, {splitPitch: 60.5}, {upperStaff:0}, {lowerVoice:' '}, {staff:1}])
    assert.throws(() => parseScoreEdits([split, {...split,...change}]), { code: 'invalid-edit' });
  const editor = await createScoreEditor(keys(chord));
  for (const wrong of [{ ...split,lowerStaff:1 }, { ...split,lowerStaff:3 }, { type:'merge-staves' as const, noteIds:['middle'],staff:1 }]) {
    await assert.rejects(editor.apply([wrong],0), {code:'invalid-edit'});
    assert.equal(editor.canUndo, false);
  }
});
