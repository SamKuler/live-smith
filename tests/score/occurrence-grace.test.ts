import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Fraction from 'fraction.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';

const fixture = (name: string) => readFileSync(new URL('./support/' + name + '.musicxml', import.meta.url), 'utf8');
const following = fixture('midi-export/grace-following');

async function notes(score: ScoreOwnerDocument) {
  const midi = parseMidiPerformance(await exportScoreMidi(score));
  const beat = (tick: number) => new Fraction(tick, midi.ticksPerQuarterNote).toFraction();
  return performanceNotes(midi).map(note => [note.pitch, beat(note.startTick), beat(note.endTick)]);
}

async function split(xml: string, at: string, partId = 'P1') {
  const source = importScoreDocument(xml);
  source.layouts = [{ id: 'solo', name: 'Part', partIds: [partId] }];
  const before = projectFromLeaf(source), editor = await createScoreOwnerEditor(before);
  const occurrenceId = before.occurrences[0]!.id;
  const { document } = await editor.apply([{ type: 'split-occurrence', occurrenceId, at }], 0);
  assert.equal(document.version, 3);
  assert.deepEqual(document.sources, before.sources);
  assert.deepEqual(await notes(document), await notes(before));
  const solo = importScoreDocument(exportScoreOwnerXml(document, 'solo'));
  return { before, split: document, solo };
}

test('a cut through the grace donor retains the exact handoff in both portable and standalone MusicXML', async () => {
  const { before, split: project, solo } = await split(following, '1/2');
  const expected = [[62, '0', '1/4'], [60, '1/4', '1'], [64, '1', '2'], [67, '2', '4']];
  assert.deepEqual(await notes(solo), expected);
  const projection = projectNotation(project);
  assert.equal(projection.view.diagnostics, undefined);
  const grace = indexScoreView(projection.view, true).view.notes.find(n => n.grace)!;
  const sourceId = project.sources[0]!.id;
  assert.equal(projection.resolve(grace.id).localId, indexScoreView(before.sources[0]!.document, true).view.notes.find(n => n.grace)!.id);
  assert.equal(projection.resolve(grace.id).sourceId, sourceId);
  const full = importScoreDocument(exportScoreOwnerXml(project));
  assert.deepEqual(await notes(full), expected);
  const reopened = importPortableScore(full);
  assert.equal(reopened.version, 3);
  assert.deepEqual(reopened.sources, before.sources);
  assert.deepEqual(await notes(reopened), expected);
});

test('a previous-note loan at a repeat exit and a following-note loan on the second pass use their own donor fragments', async () => {
  for (const [file, at, part] of [['async-measures/zero-repeat', '2', 'P'], ['midi-export/grace-repeat-pedal', '9/2', 'P1']] as const) {
    const { before, split: project, solo } = await split(fixture(file), at, part);
    assert.deepEqual(await notes(solo), await notes(before));
    assert.equal(projectNotation(project).view.diagnostics, undefined);
  }
});

test('implicit borrowing and weighted grace groups keep their attack intervals without changing the source', async () => {
  const extra = '<note><grace steal-time-following="25"/><pitch><step>F</step><octave>4</octave></pitch><voice>1</voice><type>16th</type><staff>1</staff></note>';
  for (const xml of [following.replace(' steal-time-following="25"', ''), following.replace('</note>', '</note>' + extra)]) {
    const { before, solo } = await split(xml, '1/2');
    assert.deepEqual(await notes(solo), await notes(before));
  }
});

test('a change of project meter can divide a donor without an explicit placement cut', async () => {
  const source = importScoreDocument(following);
  source.layouts = [{ id: 'solo', name: 'Piano', partIds: ['P1'] }];
  const project = projectFromLeaf(source), editor = await createScoreOwnerEditor(project);
  const { document } = await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 1, beatType: 8 }] }], 0);
  const solo = importScoreDocument(exportScoreOwnerXml(document, 'solo'));
  assert.deepEqual(await notes(solo), await notes(project));
});

test('cuts that exhaust a donor or require a recurring decimal retain project timing and expose a diagnostic', async () => {
  for (const at of ['1/4', '3/4']) {
    const { before, split: project, solo } = await split(following, at);
    assert.notDeepEqual(await notes(solo), await notes(before));
    const [diagnostic] = projectNotation(project).view.diagnostics!;
    assert.equal(typeof diagnostic === 'object' && diagnostic.values.measure, 1);
    assert.deepEqual(await notes(importPortableScore(importScoreDocument(exportScoreOwnerXml(project)))), await notes(before));
  }
});

test('an inserted grace interval is played once through cuts inside the interval and its following sustain', async () => {
  const made = following.replace('steal-time-following="25"', 'make-time="3"');
  const expected = [[62, '0', '1/4'], [60, '1/4', '5/4'], [64, '5/4', '9/4'], [67, '9/4', '17/4']];
  for (const at of ['1/2', '1/4', '1/8']) {
    const { split: project, solo } = await split(made, at);
    assert.deepEqual(await notes(solo), expected);
    assert.equal(projectNotation(project).view.diagnostics, undefined);
    if (at !== '1/8') continue;
    const editor = await createScoreOwnerEditor(project);
    const { document } = await editor.apply([
      { type: 'split-occurrence', occurrenceId: project.occurrences[0]!.id, at: '1/16' },
    ], project.revision);
    assert.deepEqual(await notes(importScoreDocument(exportScoreOwnerXml(document, 'solo'))), expected);
    assert.deepEqual(await notes(document), expected);
  }
});

test('a grace passage borrowing on both sides retains its share of the previous donor after an earlier loan', async () => {
  const shared = '<note><grace steal-time-previous="25" steal-time-following="20"/><pitch><step>A</step><octave>4</octave></pitch>' +
    '<voice>1</voice><type>eighth</type><staff>1</staff></note>';
  const xml = following.replace('<note><pitch><step>E', shared + '<note><pitch><step>E');
  const { before, solo } = await split(xml, '1/2');
  assert.deepEqual(await notes(solo), await notes(before));
});

test('a pass-specific grace keeps its attack after a cut in the second donor', async () => {
  const phrase = fixture('midi-export/grace-repeat-pedal').replace('<note><grace', '<note time-only="2"><grace');
  const { before, solo } = await split(phrase, '9/2');
  assert.deepEqual(await notes(solo), await notes(before));
});
