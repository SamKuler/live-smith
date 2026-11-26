import type { ScoreEventTransform, ScorePitchView, WrittenPitch } from '../../src/score/types.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, indexScoreView } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { writeScoreField } from '../../src/score/layout-xml.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { appendScoreSource, exportScoreOwnerXml, type ScoreProjectV3, importPortableScoreWithView, scoreLayoutPitchView, scoreOwnerView, scoreOwnerStructure, snapshotScoreOwner } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { parseMusicXml, SCORE_PROJECT_FIELD, serializeMusicXml } from '../../src/score/xml.js';

function instrument(concert: boolean, octave: number) {
  const interval = '<diatonic>' + (concert ? '1' : '-1') + '</diatonic><chromatic>' + (concert ? '2' : '-2') + '</chromatic>';
  const declaration = concert ? '<for-part><part-transpose>' + interval + '</part-transpose></for-part>' : '<transpose>' + interval + '</transpose>';
  return importScoreDocument('<score-partwise>' + (concert ? '<defaults><concert-score/></defaults>' : '') + '<part-list><score-part id="P"><part-name>Wind</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions>' + declaration + '</attributes>' +
    '<note id="head"><pitch><step>C</step><octave>' + octave + '</octave></pitch><duration>1</duration></note></measure></part></score-partwise>');
}

test('a written range limit selects the concert default for read, write, portable export and performance', async () => {
  const owner = appendScoreSource(instrument(false, 4), instrument(true, 0)), editor = await createScoreOwnerEditor(owner);
  assert.equal(scoreLayoutPitchView(owner), 'concert');
  assert.equal(scoreOwnerView(owner).pitchView, 'concert');
  assert.equal(editor.documentView().pitchView, 'concert');
  assert.throws(() => editor.documentView(undefined, 'written'), /head/);
  const first = owner.occurrences[0]!, id = projectNotation(owner).displayId(first.id, 'head')!;
  await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'C', alter: 1, octave: 4 } }], 0);
  const source = indexScoreView(editor.documentView(first.sourceId)).notes.get('head')!.view;
  assert.deepEqual([source.pitch, source.midiPitch], [{ step: 'D', alter: 1, octave: 4 }, 61]);
  const result = editor.snapshot(), file = exportScoreOwnerXml(result), restored = importPortableScoreWithView(importScoreDocument(file));
  assert.equal(restored.openingPitchView, 'concert');
  assert.equal(result.version, 3); assert.equal(restored.document.version, 3); assert.deepEqual(restored.document.sources, result.sources);
  assert.deepEqual((await projectScoreNotes(result)).notes.map(n => n.pitch).sort((a, b) => a - b), [12, 61]);
});

test('when both uniform views exceed the octave range, the historical owner, layouts, source access and notes remain available', async () => {
  const owner = appendScoreSource(instrument(false, 0), instrument(true, 0));
  const historical = projectNotation(owner, 'stable', 'native-pitch');
  const part = historical.displayId(owner.occurrences[0]!.id, 'P')!;
  owner.layouts = [{ id: 'wind', name: 'Wind', partIds: [part] }];
  assert.deepEqual(snapshotScoreOwner(owner), owner);
  const structure = scoreOwnerStructure(owner);
  assert.equal(structure.noteCount, 2); assert.deepEqual(structure.parts.map(p => p.id), owner.occurrences.map(o => historical.displayId(o.id, 'P')));
  const body = parseMusicXml(historical.view.xml, true);
  writeScoreField(body.documentElement!, SCORE_PROJECT_FIELD, JSON.stringify(owner));
  const restored = importPortableScoreWithView(importScoreDocument(serializeMusicXml(body)));
  assert.equal(restored.document.version, 3); assert.deepEqual(restored.document, owner);
  const editor = await createScoreOwnerEditor(restored.document);
  assert.deepEqual(editor.projectSources?.map(s => s.id), owner.sources.map(s => s.id));
  assert.throws(() => editor.documentView(), /Written: Note .*head.*Concert: Note .*head/);
  for (const mode of ['concert', 'written'] as const) assert.throws(() => editor.documentView(undefined, mode), /head/);
  for (const s of owner.sources) assert.equal(editor.documentView(s.id).xml, s.document.xml);
  const sounding = await projectScoreNotes(restored.document);
  assert.deepEqual(sounding.notes.map(n => n.pitch).sort((a, b) => a - b), [10, 12]);
  await editor.apply([{ type: 'set-pitch', noteId: 'head', pitch: { step: 'D', octave: 4 } }], 0, { sourceId: owner.sources[1]!.id });
  assert.equal(editor.documentView().pitchView, 'written');
});

test('a full-view consumer rejects an unrenderable candidate before saving or advancing history', async () => {
  const viewWork = { requireFullView: true } as const;
  const written = instrument(false, 0), concert = instrument(true, 0);
  const editor = await createScoreOwnerEditor(written, viewWork);
  let saves = 0;
  await assert.rejects(editor.append(concert, 0, async () => { saves++; }, viewWork), /Written:.*Concert:/);
  assert.equal(saves, 0); assert.deepEqual(editor.snapshot(), written);
  assert.deepEqual([editor.canUndo, editor.canRedo], [false, false]);

  const owner = appendScoreSource(instrument(false, 4), concert);
  const active = await createScoreOwnerEditor(owner, viewWork), sourceId = owner.sources[0]!.id;
  const low = [{ type: 'set-pitch', noteId: 'head', pitch: { step: 'C', octave: 0 } }] as const;
  await assert.rejects(active.apply(low, 0, { ...viewWork, sourceId }), /Written:.*Concert:/);
  assert.deepEqual(active.snapshot(), owner); assert.equal(active.canUndo, false);

  await active.apply(low, 0, { sourceId });
  const unavailable = active.snapshot();
  await assert.rejects(createScoreOwnerEditor(unavailable, viewWork), /Written:.*Concert:/);
  await active.undo(1, viewWork);
  assert.equal(active.documentView().pitchView, 'concert'); assert.equal(active.canRedo, true);
  await assert.rejects(active.redo(2, viewWork), /Written:.*Concert:/);
  assert.equal(active.snapshot().revision, 2); assert.equal(active.canRedo, true);
});

test('a retained source with no remaining occurrence does not participate in full score pitch admission', async () => {
  const { arrangeScore } = await import('../../src/score/project.js');
  const project = appendScoreSource(instrument(false, 0), instrument(true, 0));
  const owner = await arrangeScore(project, [{ type: 'remove-occurrence', occurrenceId: project.occurrences[1]!.id }]);
  const editor = await createScoreOwnerEditor(owner, { requireFullView: true });
  assert.equal(editor.documentView().pitchView, 'written'); assert.equal(editor.projectSources?.length, 2);
  const shown = indexScoreView(editor.documentView(undefined, 'written'), true).view.notes;
  assert.deepEqual(shown.map(n => [n.pitch, n.midiPitch]), [[{ step: 'C', octave: 0 }, 10]]);
  assert.throws(() => editor.documentView(undefined, 'concert'), /octaves/);
  assert.equal(editor.documentView(owner.sources[1]!.id).pitchView, 'concert');
  const restored = importPortableScoreWithView(importScoreDocument(exportScoreOwnerXml(owner))).document;
  assert.equal(restored.version, 3); assert.deepEqual(restored.sources, owner.sources); assert.deepEqual(restored.occurrences, owner.occurrences);
});

test('the historical cropped MusicXML file restores sources, their omitted note and the written occurrence clock', async () => {
  const { readFileSync } = await import('node:fs');
  const old = readFileSync(new URL('./fixtures/cropped-transposing-project-v3.musicxml', import.meta.url), 'utf8');
  const opened = importPortableScoreWithView(importScoreDocument(old));
  assert.equal(opened.document.version, 3);
  const owner = opened.document;
  assert.deepEqual([owner.sources.length, owner.occurrences.length, owner.occurrences[1]!.sourceStart, owner.occurrences[1]!.sourceEnd], [2, 2, '1', '2']);
  const editor = await createScoreOwnerEditor(owner, { requireFullView: true });
  const native = indexScoreView(editor.documentView(owner.sources[1]!.id), true).view.notes;
  assert.deepEqual(native.map(n => [n.id, n.midiPitch]), [['concert-limit', 12], ['in-crop', 62]]);
  const visible = indexScoreView(editor.documentView(), true).view.notes.filter(n => n.pitch);
  assert.deepEqual(visible.map(n => [n.pitch, n.at, n.midiPitch]), [[{ step: 'C', octave: 0 }, '0', 10], [{ step: 'C', octave: 4 }, '0', 62]]);
  assert.equal(editor.documentView().pitchView, 'written');
  await editor.apply([{ type: 'set-pitch', noteId: visible[1]!.id, pitch: { step: 'D', octave: 4 } }], 0, { pitchView: 'written', requireFullView: true });
  const after = indexScoreView(editor.documentView(owner.sources[1]!.id), true).view.notes;
  assert.deepEqual(after.map(n => [n.id, n.midiPitch]), [['concert-limit', 12], ['in-crop', 64]]);
  assert.deepEqual((await projectScoreNotes(editor.snapshot())).notes.map(n => n.pitch).sort((a, b) => a - b), [10, 64]);
  const restored = await editor.undo(1); assert.equal(restored.version, 3); assert.deepEqual(restored.sources, owner.sources);
  const edited = old.replace(/(<divisions>1<\/divisions>)(<\/attributes><attributes><divisions>)/, '$1<for-part><part-transpose><chromatic>7</chromatic></part-transpose></for-part>$2');
  assert.notEqual(edited, old);
  assert.equal(importPortableScoreWithView(importScoreDocument(edited)).document.version, 1);
});

test('named parts resolve, export and edit their own written values when another part blocks the full score mode', async () => {
  const { scoreLayoutView } = await import('../../src/score/project.js');
  const owner = appendScoreSource(instrument(false, 4), instrument(true, 0)), parts = scoreOwnerStructure(owner).parts;
  owner.layouts = parts.map((p, i) => ({ id: 'solo' + i, name: 'Solo', partIds: [p.id] }));
  const editor = await createScoreOwnerEditor(owner, { requireFullView: true });
  assert.equal(editor.documentView().pitchView, 'concert'); assert.throws(() => editor.documentView(undefined, 'written'), /octaves/);
  assert.deepEqual(owner.layouts.map(l => scoreLayoutPitchView(owner, l.id)), ['written', 'concert']);
  assert.throws(() => editor.documentView(owner.sources[0]!.id, 'written', 'solo0'), /source or a score layout/);
  const named = editor.documentView(undefined, 'written', 'solo0'), notes = indexScoreView(named, true).view.notes;
  assert.equal(named.xml, scoreLayoutView(owner, 'solo0', 'written').xml);
  assert.deepEqual(notes.map(n => [n.partId, n.pitch, n.midiPitch]), [[parts[0]!.id, { step: 'C', octave: 4 }, 58]]);
  const portable = importPortableScoreWithView(importScoreDocument(exportScoreOwnerXml(owner, 'solo0')));
  assert.equal(portable.openingPitchView, 'written'); assert.equal(portable.document.version, 1);
  assert.equal(indexScoreView(portable.document, true).notes.size, 1);
  await editor.apply([{ type: 'set-pitch', noteId: notes[0]!.id, pitch: { step: 'D', octave: 4 } }], 0, { pitchView: 'written', requireFullView: true });
  assert.equal(indexScoreView(editor.documentView(), true).notes.get(notes[0]!.id)!.view.midiPitch, 60);
  const restored = await editor.undo(1); assert.equal(restored.version, 3); assert.deepEqual(restored.sources, owner.sources);
});

test('a cropped continuation keeps its backing sound across an instrument change and edits the complete source sustain', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { projectFromLeaf } = await import('../../src/score/project.js');
  const backing = scorePerformanceView((await importClipScore([{ pitch: 60, startTime: 0, duration: 2, velocity: 91, releaseVelocity: 57 }], { title: 'Held note', sourceEndBeat: 2 })).document);
  const noteId = backing.bindings[0]!.noteId, partId = backing.defaults[0]!.partId;
  const transpose = (d: number, c: number) => '<attributes><transpose><diatonic>' + d + '</diatonic><chromatic>' + c + '</chromatic></transpose></attributes>';
  backing.xml = importScoreDocument('<score-partwise><part-list><score-part id="' + partId + '"><part-name>Winds</part-name></score-part><score-part id="Flute"><part-name>Flute</part-name></score-part></part-list>' +
    '<part id="' + partId + '"><measure number="1"><attributes><divisions>1</divisions></attributes>' + transpose(-1, -2) + '<note id="' + noteId + '"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice></note><backup><duration>1</duration></backup>' + transpose(-4, -7) + '</measure></part>' +
    '<part id="Flute"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="rest"><rest/><duration>2</duration><voice>1</voice></note></measure></part></score-partwise>').xml;
  const owner = projectFromLeaf(backing), full = owner.occurrences[0]!, crop = { id: 'excerpt', sourceId: full.sourceId, sourceStart: '1', sourceEnd: '2', at: '2' };
  owner.occurrences.push(crop);
  const projection = projectNotation(owner), excerptId = projection.displayId(crop.id, noteId)!, wholeId = projection.displayId(full.id, noteId)!;
  const excerptPart = projection.displayId(crop.id, partId)!, flute = projection.displayId(crop.id, 'Flute')!;
  const performances = async (doc: typeof owner) => (await projectScoreNotes(doc)).notes.map(n => ({ id: n.id, pitch: n.pitch, start: n.start.toFraction(), end: n.end.toFraction(), velocity: n.velocity, release: n.releaseVelocity })).sort((a, b) => a.start.localeCompare(b.start));
  const baseline = await performances(owner);
  assert.deepEqual(baseline.map(n => [n.pitch, n.start, n.end, n.velocity, n.release]), [[60, '0', '2', 91, 57], [60, '2', '3', 91, 57]]);
  for (const mode of ['written', 'concert'] as const) {
    const editor = await createScoreOwnerEditor(owner);
    const view = () => indexScoreView(editor.documentView(undefined, mode), true);
    const fragment = view().notes.get(excerptId)!.view, whole = view().notes.get(wholeId)!.view;
    assert.deepEqual([whole.pitch, fragment.pitch, whole.midiPitch, fragment.midiPitch], [{ step: mode === 'written' ? 'D' : 'C', octave: 4 }, { step: mode === 'written' ? 'G' : 'C', octave: 4 }, 60, 60]);
    const pitch = { step: mode === 'written' ? 'A' : 'D', octave: 4 } as const;
    const revision = await editor.apply([{ type: 'set-pitch', noteId: excerptId, pitch }], 0, { pitchView: mode });
    assert.deepEqual([view().notes.get(excerptId)!.view.pitch, view().notes.get(wholeId)!.view.pitch], [pitch, { step: mode === 'written' ? 'E' : 'D', octave: 4 }]);
    assert.equal(revision.document.version, 3); assert.deepEqual(revision.document.sources[0]!.document.bindings, backing.bindings);
    assert.deepEqual(await performances(revision.document), baseline.map(n => ({ ...n, pitch: 62 })));
    await editor.undo(1); assert.deepEqual(editor.snapshot(), { ...owner, revision: 2 });
    await editor.apply([{ type: 'add-chord-note', noteId: excerptId, input: { kind: 'pitched', pitch } }], 2, { pitchView: mode });
    assert.ok(view().view.notes.some(n => n.partId === excerptPart && n.chord && n.midiPitch === 62 && n.pitch?.step === pitch.step));
    await editor.undo(3);
    const lane = { voice: '1', staff: 1 };
    const copied = await editor.apply([{
      type: 'transform-events', mode: 'copy', noteIds: [excerptId], anchorNoteId: excerptId, target: { partId: flute, measureIndex: fragment.measureIndex, offset: '0' },
      lanes: [{ from: { partId: excerptPart, ...lane }, to: { partId: flute, ...lane } }], pitch: { basis: 'written', chromatic: 2, diatonic: 1 }
    }], 4, { pitchView: mode });
    assert.equal(copied.document.version, 3);
    const output = view().view.notes.find(n => n.partId === flute && n.kind === 'pitched')!;
    assert.deepEqual([output.pitch, output.midiPitch], [{ step: mode === 'written' ? 'A' : 'D', octave: 4 }, mode === 'written' ? 69 : 62]);
    await editor.undo(5);
    assert.deepEqual(editor.snapshot(), { ...owner, revision: 6 });
  }
});

test('a writable cropped pitch does not require the omitted attack to fit the requested notation', async () => {
  const { projectFromLeaf } = await import('../../src/score/project.js');
  const trans = (d: number, c: number) => '<attributes><for-part><part-transpose><diatonic>' + d + '</diatonic><chromatic>' + c + '</chromatic></part-transpose></for-part></attributes>';
  const xml = '<score-partwise><defaults><concert-score/></defaults><part-list><score-part id="P"><part-name>Winds</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>' + trans(1, 2) +
    '<note id="head"><pitch><step>C</step><octave>0</octave></pitch><duration>2</duration></note><backup><duration>1</duration></backup>' + trans(-1, -2) + '</measure></part></score-partwise>';
  const owner = projectFromLeaf(importScoreDocument(xml), { playback: { current: { sourceStart: '1', sourceEnd: '2' } } });
  for (const kind of ['set', 'chord', 'transform'] as const) {
    const editor = await createScoreOwnerEditor(owner, { requireFullView: true }), read = () => indexScoreView(editor.documentView(undefined, 'written'), true).view.notes;
    const [fragment] = read(); assert.deepEqual(fragment!.pitch, { step: 'D', octave: 0 });
    assert.throws(() => editor.documentView(owner.sources[0]!.id, 'written'), /head/);
    const desired = { step: 'D', alter: 1, octave: 0 } as const;
    const entry = kind === 'set' ? { type: 'set-pitch' as const, noteId: fragment!.id, pitch: desired } : kind === 'chord' ?
      { type: 'add-chord-note' as const, noteId: fragment!.id, input: { kind: 'pitched' as const, pitch: desired } } :
      {
        type: 'transform-events' as const, mode: 'move' as const, noteIds: [fragment!.id], anchorNoteId: fragment!.id,
        target: { partId: fragment!.partId, measureIndex: fragment!.measureIndex, offset: '0' }, pitch: { basis: 'written' as const, chromatic: 1, diatonic: 0 }
      };
    await editor.apply([entry], 0, { pitchView: 'written', requireFullView: true });
    assert.ok(read().some(n => n.pitch?.step === 'D' && n.pitch.alter === 1 && n.midiPitch === 13));
    assert.deepEqual(await editor.undo(1), { ...owner, revision: 2 });
  }
});

function windingSustain(concert: boolean) {
  const instrument = (diatonic: number, chromatic: number) => {
    const fields = '<diatonic>' + diatonic + '</diatonic><chromatic>' + chromatic + '</chromatic>';
    return '<attributes>' + (concert ? '<for-part><part-transpose>' + fields + '</part-transpose></for-part>' : '<transpose>' + fields + '</transpose>') + '</attributes>';
  };
  return importScoreDocument('<score-partwise>' + (concert ? '<defaults><concert-score/></defaults>' : '') +
    '<part-list><score-part id="Wind"><part-name>Winds</part-name></score-part><score-part id="Flute"><part-name>Flute</part-name></score-part></part-list>' +
    '<part id="Wind"><measure number="1"><attributes><divisions>1</divisions></attributes>' + instrument(concert ? 1 : -1, concert ? 2 : -2) +
    '<note id="head"><pitch><step>' + (concert ? 'C' : 'D') + '</step><octave>' + (concert ? '0' : '4') + '</octave></pitch><duration>2</duration><voice>1</voice></note><backup><duration>1</duration></backup>' +
    instrument(concert ? -1 : -4, concert ? -2 : -7) + '</measure></part>' +
    '<part id="Flute"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="target"><rest/><duration>2</duration><voice>1</voice></note></measure></part></score-partwise>');
}

async function assertWindTransform(owner: ScoreProjectV3,
  pitchView: ScorePitchView, mode: ScoreEventTransform['mode'], interval: ScoreEventTransform['pitch'],
  expected: WrittenPitch, sounding: number, selectLast = false) {
  const { projectEventTransform } = await import('../../src/score/event-transform-preview.js');
  const editor = await createScoreOwnerEditor(owner, { requireFullView: true }), baseline = editor.snapshot(), revision = owner.revision;
  const index = indexScoreView(editor.documentView(undefined, pitchView), true);
  const original = index.view.notes.filter(n => n.kind === 'pitched');
  const selected = selectLast ? original.at(-1)! : original[0]!, rest = index.view.notes.find(n => n.kind === 'rest' && n.measureIndex === selected.measureIndex)!;
  const lane = { staff: 1, voice: '1' };
  const edit: ScoreEventTransform = {
    type: 'transform-events', mode, noteIds: [selected.id], anchorNoteId: selected.id,
    target: { partId: rest.partId, measureIndex: rest.measureIndex, offset: '0' }, lanes: [{ from: { partId: selected.partId, ...lane }, to: { partId: rest.partId, ...lane } }],
    ...(interval ? { pitch: interval } : {})
  };
  const preview = projectEventTransform(index, edit);
  assert.deepEqual(preview.notes.map(n => [n.pitch, n.soundingPitch]), original.map(() => [expected, sounding]));
  const saved = await editor.apply([edit], revision, { pitchView, requireFullView: true });
  assert.equal(saved.document.revision, revision + 1);
  const heads = indexScoreView(editor.documentView(undefined, pitchView), true).view.notes.filter(n => n.kind === 'pitched');
  const target = heads.filter(n => n.partId === rest.partId), retained = heads.filter(n => n.partId === selected.partId);
  assert.deepEqual(target.map(n => [n.pitch, n.midiPitch, n.at]), preview.notes.map(n => [n.pitch, n.soundingPitch, n.sharedAt]));
  assert.deepEqual(retained.map(n => n.id), mode === 'copy' ? original.map(n => n.id) : []);
  assert.deepEqual(await editor.undo(revision + 1), { ...baseline, revision: revision + 2 });
}

test('keeping the sound of a cropped tail uses its visible starting context for omitted and explicit zero intervals', async () => {
  const { projectFromLeaf } = await import('../../src/score/project.js');
  const owner = projectFromLeaf(windingSustain(true), { playback: { current: { sourceStart: '1', sourceEnd: '2' } } });
  for (const view of ['written', 'concert'] as const) for (const mode of ['copy', 'move'] as const)
    for (const pitch of [undefined, { basis: 'sounding', chromatic: 0, diatonic: 0 }] as const)
      await assertWindTransform(owner, view, mode, pitch, { step: 'C', octave: 0 }, 12);
});

test('an authored attack and its rebarred continuation use the same written interval as the unbroken sustain', async () => {
  const { projectFromLeaf } = await import('../../src/score/project.js');
  const owner = projectFromLeaf(windingSustain(false)), editor = await createScoreOwnerEditor(owner);
  const changed = await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 1, beatType: 4 }] }], 0);
  assert.equal(changed.document.version, 3);
  assert.deepEqual(indexScoreView(editor.documentView(undefined, 'written'), true).view.notes.filter(n => n.kind === 'pitched').map(n => [n.pitch, n.midiPitch]),
    [[{ step: 'D', octave: 4 }, 60], [{ step: 'G', octave: 4 }, 60]]);
  for (const score of [owner, changed.document]) for (const view of ['written', 'concert'] as const) for (const mode of ['copy', 'move'] as const)
    for (const selectLast of score === owner ? [false] : [false, true])
      await assertWindTransform(score, view, mode, { basis: 'written', chromatic: 2, diatonic: 1 }, { step: view === 'written' ? 'E' : 'D', octave: 4 }, view === 'written' ? 64 : 62, selectLast);
});
