import { unversionedProjectEnvelope } from './support/portable-project.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, scoreOwnerView } from '../../src/score/project.js';
import { annotatedScore } from './support/musicxml.js';

test('repeated occurrences share one chord insertion and return the new head in both clicked parts', async () => {
  const leaf = importScoreDocument(annotatedScore), project = appendScoreSource(leaf, leaf);
  const occurrence = project.occurrences[0]!;
  project.occurrences = [{ ...occurrence, id: 'take' }, { ...occurrence, id: 'take-two' }];
  const editor = await createScoreOwnerEditor(project);
  const score = inspectScoreDocument(editor.documentView());
  const notes = score.parts.map(part => score.notes.find(note => note.partId === part.id && note.id.endsWith('-bass'))!);
  const result = await editor.apply(notes.map(note => ({ type: 'add-chord-note', noteId: note.id,
    input: { kind: 'pitched', pitch: { step: 'G', octave: 2 } } })), 0);
  const after = inspectScoreDocument(editor.documentView());
  assert.deepEqual(after.notes.filter(note => note.midiPitch === 43).map(note => note.id), result.selection);
  assert.equal(result.selection.length, 2);
  await editor.undo(1);
  const before = editor.snapshot();
  await assert.rejects(editor.apply(notes.map((note, i) => ({ type: 'set-pitch', noteId: note.id, pitch: { step: i ? 'F' : 'G', octave: 2 } })), 2), /same source item/);
  assert.deepEqual(editor.snapshot(), before);
  assert.equal(editor.canRedo, true);
});

test('repeated occurrences agree on a written TAB chord pitch and its requested string', async () => {
  const leaf = importScoreDocument(annotatedScore), project = appendScoreSource(leaf, leaf);
  const occurrence = project.occurrences[0]!;
  project.occurrences = [occurrence, { ...occurrence, id: 'repeat' }];
  const editor = await createScoreOwnerEditor(project);
  const notes = inspectScoreDocument(editor.documentView()).notes.filter(note => note.id.endsWith('-bass'));
  assert.equal(notes.length, 2);
  const pitch = { step: 'D', alter: -1, octave: 4 } as const;
  const edits = (strings: number[]) => notes.map((note, index) => ({
    type: 'add-chord-note' as const, noteId: note.id, input: { kind: 'pitched' as const, pitch, string: strings[index]! },
  }));

  await assert.rejects(editor.apply(edits([3, 4]), 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply(edits([4, 4]), 0);
  const added = inspectScoreDocument(editor.documentView()).notes.filter(note => result.selection?.includes(note.id));
  const expected = [pitch, 61, { string: 4, fret: 11 }];
  assert.deepEqual(added.map(note => [note.pitch, note.midiPitch, note.tab]), [expected, expected]);
});

test('a full-score gesture preserves source performance endpoints and rolls back both leaves on failure', async () => {
  const record = { startTime: 0.13, duration: 1.06, pitch: 60, velocity: 82, probability: 0.7 };
  const clip = await importClipScore([record], { title: 'Guitar' });
  const project = appendScoreSource(clip.document, clip.document), editor = await createScoreOwnerEditor(project);
  const score = inspectScoreDocument(editor.documentView());
  const [first, second] = score.parts.map(part => score.notes.find(note => note.partId === part.id && note.kind === 'pitched')!);
  const edit = { type: 'set-pitch' as const, noteId: first!.id, pitch: { step: 'D' as const, octave: 4 } };
  await assert.rejects(editor.apply([edit, { type: 'set-tab', noteId: second!.id, string: 1, fret: 1 }], 0), /tuning/);
  assert.deepEqual(editor.snapshot(), project); assert.equal(editor.canUndo, false);
  const result = await editor.apply([edit, { ...edit, noteId: second!.id }], 0);
  if (result.document.version !== 3) assert.fail('Expected a project');
  for (const [i, source] of result.document.sources.entries()) {
    const group = source.document.groups[0]!;
    if (group.kind !== 'clip') assert.fail('Expected a Clip source');
    const original = project.sources[i]!.document.groups[0]!;
    assert.deepEqual(group.endpointResiduals, original.endpointResiduals);
    assert.deepEqual(group.sources[0], { ...clip.clipSource.sources[0], pitch: 62 });
  }
  assert.deepEqual(result.selection, [first!.id, second!.id]);
  assert.deepEqual(await editor.undo(1), { ...project, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...result.document, revision: 3 });
});

test('inserted notes, cursor and markings return to their initiating occurrence', async () => {
  const leaf = importScoreDocument(annotatedScore), project = appendScoreSource(leaf, leaf);
  const editor = await createScoreOwnerEditor(project), before = inspectScoreDocument(editor.documentView());
  const partId = before.parts[1]!.id;
  const position = { partId, measureIndex: 1, offset: '1', voice: '1', staff: 1 };
  const result = await editor.apply([{ type: 'insert-event', position, duration: { value: 'quarter', dots: 0 },
    content: { kind: 'chord', notes: [{ kind: 'tab', string: 2, fret: 3 }] } }], 0);
  assert.equal(result.cursor?.partId, partId);
  const inserted = inspectScoreDocument(editor.documentView()).notes.filter(note => result.selection.includes(note.id));
  assert.deepEqual(inserted.map(note => [note.partId, note.tab, note.at]), [[partId, { string: 2, fret: 3 }, '5']]);
  const mark = await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'words', position, placement: 'above', text: 'dolce' } }], 1);
  const written = inspectScoreDocument(editor.documentView()).annotations.find(a => a.id === mark.annotationSelection);
  assert.ok(written?.kind === 'words' && written.text === 'dolce' && written.position.partId === partId);
  if (mark.document.version !== 3) assert.fail('Expected a project');
  assert.deepEqual(mark.document.sources[0], project.sources[0]);
  await assert.rejects(editor.apply([{ type: 'insert-annotation', annotation: { kind: 'slur', placement: null,
    startNoteId: before.notes[0]!.id, endNoteId: inserted[0]!.id } }], 2), /same score occurrence/);
  assert.deepEqual(editor.snapshot(), mark.document);
});

test('occurrence namespace is stable under later additions and older portable IDs reopen the backing', async () => {
  const clip = await importClipScore([{ startTime: 0.13, duration: 1.06, pitch: 60 }], { title: 'Voice' });
  const project = appendScoreSource(clip.document, clip.document);
  project.occurrences[0]!.id = 'scene-one'; project.occurrences[1]!.id = 'other';
  const old = inspectScoreDocument(scoreOwnerView(project));
  project.occurrences.push({ ...project.occurrences[0]!, id: 'scene-one-more' });
  assert.deepEqual(inspectScoreDocument(scoreOwnerView(project)).notes.slice(0, old.notes.length), old.notes);
  const portable = unversionedProjectEnvelope(exportScoreOwnerXml(project)).replaceAll('scene.one.more-', 'scene-one-more-').replaceAll('scene.one-', 'scene-one-');
  const roundtrip = importPortableScore(importScoreDocument(portable));
  assert.deepEqual(roundtrip, project);
});

test('a duration batch can select overlapping subsets of a repeated source with independent feedback', async () => {
  const clip = await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 64, startTime: 2, duration: 1 }], { title: 'Motif' });
  const project = appendScoreSource(clip.document, clip.document);
  project.occurrences.push({ ...project.occurrences[0]!, id: 'again' });
  const editor = await createScoreOwnerEditor(project);
  const score = inspectScoreDocument(editor.documentView());
  const parts = score.parts.map(part => score.notes.filter(note => note.partId === part.id && note.kind === 'pitched'));
  const selection = [parts[0]![0]!.id, parts[2]![0]!.id, parts[2]![1]!.id, parts[1]![1]!.id];
  const result = await editor.apply([{ type: 'set-duration', noteIds: selection, duration: { value: 'eighth', dots: 0 } }], 0);
  assert.deepEqual(new Set(result.selection), new Set(selection));
  const changed = inspectScoreDocument(editor.documentView());
  assert.deepEqual(changed.parts.map(part => changed.notes.filter(note => note.partId === part.id && note.kind === 'pitched').map(note => note.duration)),
    [['1/2','1/2'], ['1','1/2'], ['1/2','1/2']]);
  await editor.undo(1);
  const before = editor.snapshot();
  await assert.rejects(editor.apply([
    { type: 'set-duration', noteIds: parts[0]!.map(note => note.id), duration: { value: 'eighth', dots: 0 } },
    { type: 'set-duration', noteIds: [parts[2]![1]!.id], duration: { value: 'half', dots: 0 } },
  ], 2), /same source item/);
  assert.deepEqual(editor.snapshot(), before);
});

test('deleting through an alias conflicts with edits that require the same sustain, while independent marks and sequential edits still compose', async () => {
  const leaf = importScoreDocument(annotatedScore), project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.occurrences[0]!.sourceId;
  const editor = await createScoreOwnerEditor(project);
  const score = inspectScoreDocument(editor.documentView());
  const [first, second] = score.parts.map(part => score.notes.find(note => note.partId === part.id && note.tab?.string === 2)!);
  const remove = { type: 'delete-note' as const, noteId: second!.id };
  const pitch = { type: 'set-pitch' as const, noteId: first!.id, pitch: { step: 'G' as const, octave: 4 } };
  const lyric = score.annotations.find(mark => mark.kind === 'lyric' && mark.noteId === first!.id)!;
  const slur = score.annotations.find(mark => mark.kind === 'slur' && mark.position.partId === first!.partId)!;
  const end = score.notes.find(note => note.partId === second!.partId && note.id.endsWith('-next'))!;
  const required: import('../../src/score/types.js').ScoreEdit[] = [
    pitch, { type: 'set-duration', noteIds: [first!.id], duration: { value: 'eighth', dots: 0 } },
    { type: 'add-chord-note', noteId: first!.id, input: { kind: 'pitched', pitch: { step: 'A', octave: 4 } } },
    { type: 'update-annotation', annotationId: lyric.id, change: { kind: 'lyric', verse: '2' } },
  ];
  for (const edit of required) {
    await assert.rejects(editor.apply([edit, remove], 0), /same source item/);
    await assert.rejects(editor.apply([remove, edit], 0), /same source item/);
  }
  await assert.rejects(editor.apply([
    { type: 'update-annotation', annotationId: slur.id, change: { kind: 'slur', placement: 'below' } },
    { type: 'delete-note', noteId: end.id },
  ], 0), /same source item/);
  assert.equal(editor.canUndo, false); assert.deepEqual(editor.snapshot(), project);

  await editor.apply([pitch, { type: 'set-lyric', noteId: second!.id, verse: '1', text: 'ensemble' }], 0);
  const changed = inspectScoreDocument(editor.documentView());
  for (const note of [first!, second!]) {
    assert.equal(changed.notes.find(value => value.id === note.id)!.midiPitch, 67);
    assert.ok(changed.annotations.some(mark => mark.kind === 'lyric' && mark.noteId === note.id && mark.runs[0]?.text === 'ensemble'));
  }
  await editor.apply([pitch, { ...remove, noteId: first!.id }], 1);
  assert.ok(inspectScoreDocument(editor.documentView()).notes.every(note => note.id !== first!.id && note.id !== second!.id));
});

test('duration feedback follows each actual input event in caller order, including generated rest segments', async () => {
  const leaf = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Line</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note><forward><duration>1</duration></forward><note id="b"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note><note id="r"><rest/><duration>1</duration></note></measure><measure number="2"><note><rest/><duration>4</duration></note></measure></part></score-partwise>');
  const project = appendScoreSource(leaf, leaf); project.occurrences[1]!.sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project);
  const view = inspectScoreDocument(editor.documentView()), [one, two] = view.parts;
  const id = (part: string, at: string) => view.notes.find(n => n.partId === part && n.at === at)!.id;
  const a1 = id(one!.id,'0'), b1 = id(one!.id,'2'), a2 = id(two!.id,'0');
  for (const [revision, selection, partId, offset] of [
    [0, [a1,b1,a2], two!.id, '1/2'], [2, [a2,a1,b1], one!.id, '5/2'],
    [4, [b1,a2,a1], one!.id, '1/2'],
  ] as const) {
    const result = await editor.apply([{ type: 'set-duration', noteIds: [...selection], duration: {value: 'eighth', dots: 0} }], revision);
    assert.deepEqual(result.selection, selection);
    assert.deepEqual(result.cursor, { partId, measureIndex: 0, voice: '1', staff: 1, offset });
    await editor.undo(revision+1);
  }
  const result = await editor.apply([{ type: 'set-duration', noteIds: [id(one!.id,'3'), id(two!.id,'3')], duration: { value: 'half', dots: 0 } }], 6);
  const after = inspectScoreDocument(editor.documentView());
  assert.deepEqual(result.selection.map(id => { const n = after.notes.find(n => n.id === id)!; return [n.partId,n.at,n.duration]; }),
    [[one!.id,'3','1'],[one!.id,'4','1'],[two!.id,'3','1'],[two!.id,'4','1']]);
  assert.deepEqual(result.cursor, { partId: two!.id, measureIndex: 1, offset: '1', voice: '1', staff:1 });
});

test('repeated notation and TAB share sounding pitch and preserve compatible fingering', async () => {
  const leaf = importScoreDocument(annotatedScore), project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project), index = inspectScoreDocument(editor.documentView());
  const [a,b] = index.parts.map(part => index.notes.find(note => note.partId === part.id && note.tab?.string === 2)!.id);
  const pitch = { type: 'set-pitch' as const, noteId: a!, pitch: { step: 'F' as const, octave: 4 } };
  const tab = { type: 'set-tab' as const, noteId: b!, string: 2, fret: 7 };
  for (const pair of [[pitch,tab],[tab,pitch]]) await assert.rejects(editor.apply(pair,0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  for (const [revision, pair] of [[0,[pitch,{ ...tab, string: 1, fret: 1 }]], [2,[{ ...tab, string: 1, fret: 1 },pitch]]] as const) {
    await editor.apply(pair, revision);
    const written = inspectScoreDocument(editor.documentView()).notes.filter(note => note.id === a || note.id === b);
    for (const note of written) { assert.equal(note.midiPitch,65); assert.deepEqual(note.tab,{ string: 1, fret: 1 }); }
    await editor.undo(revision+1);
  }
  const lowPitch = { ...pitch, pitch: { step: 'F' as const, octave: 3 } }, lowTab = { ...tab, string: 4, fret: 3 };
  for (const [revision, pair] of [[4,[lowPitch,lowTab]],[6,[lowTab,lowPitch]]] as const) {
    await editor.apply(pair,revision);
    for (const note of inspectScoreDocument(editor.documentView()).notes.filter(n => n.id === a || n.id === b)) {
      assert.equal(note.midiPitch,53); assert.deepEqual(note.tab,{string:4,fret:3});
    }
    await editor.undo(revision + 1);
  }
});

test('repeated notation and TAB reject an occupied string when merging a written pitch with a fingering', async () => {
  const leafEditor = await createScoreEditor(importScoreDocument(annotatedScore));
  const leaf = (await leafEditor.apply([{ type: 'set-tab', noteId: 'chord', string: 1, fret: 3 }], 0)).document;
  const project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project), view = inspectScoreDocument(editor.documentView());
  const [a, b] = view.parts.map(part => view.notes.find(note => note.partId === part.id && note.tab?.string === 2)!.id);
  const pitch = { type: 'set-pitch' as const, noteId: a!, pitch: { step: 'F' as const, octave: 4 } };
  const tab = { type: 'set-tab' as const, noteId: b!, string: 1, fret: 1 };
  for (const edits of [[pitch, tab], [tab, pitch]]) {
    await assert.rejects(editor.apply(edits, project.revision), /already occupied/);
    assert.deepEqual(editor.snapshot(), project);
    assert.equal(editor.canUndo, false);
  }
});

test('changes to shared markings compare edited fields at the original marking ID', async () => {
  const leaf = importScoreDocument(annotatedScore), project = appendScoreSource(leaf, leaf);
  project.occurrences[1]!.sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project), index = inspectScoreDocument(editor.documentView());
  const [a,b] = index.parts.map(part => ({ slur: index.annotations.find(mark => mark.kind === 'slur' && mark.position.partId === part.id)!.id,
    direction: index.directions.find(value => value.position.partId === part.id)!,
    chord: index.notes.find(note => note.partId === part.id && note.id.endsWith('-chord'))!.id,
    bass: index.notes.find(note => note.partId === part.id && note.id.endsWith('-bass'))!.id }));
  await assert.rejects(editor.apply([
    { type: 'update-annotation', annotationId: a!.slur, change: { kind: 'slur', startNoteId: a!.chord } },
    { type: 'update-annotation', annotationId: b!.slur, change: { kind: 'slur', startNoteId: b!.bass } },
  ], 0), /same source item/);
  await assert.rejects(editor.apply([
    { type: 'update-direction', directionId: a!.direction.id, position: { ...a!.direction.position, offset: '1' } },
    { type: 'update-direction', directionId: b!.direction.id, position: { ...b!.direction.position, offset: '2' } },
  ], 0), /same source item/);
  assert.deepEqual(editor.snapshot(),project);
  await editor.apply([
    { type: 'update-annotation', annotationId: a!.slur, change: { kind: 'slur', startNoteId: a!.chord } },
    { type: 'update-annotation', annotationId: b!.slur, change: { kind: 'slur', placement: 'below' } },
  ], 0);
  const slurs = inspectScoreDocument(editor.documentView()).annotations.filter(mark => mark.kind === 'slur');
  assert.deepEqual(slurs.map(mark => ['start' in mark && mark.start,mark.placement]),[[{noteId:a!.chord},'below'],[{noteId:b!.chord},'below']]);
});

test('note and marking feedback follows the selection kind of the final command', async () => {
  const leaf = importScoreDocument(annotatedScore), editor = await createScoreOwnerEditor(appendScoreSource(leaf,leaf));
  const score = inspectScoreDocument(editor.documentView());
  const noteId = score.notes[0]!.id, mark = score.annotations.find(item => item.kind === 'words' && item.position.partId === score.parts[1]!.id)!;
  const pitch = {type:'set-pitch' as const, noteId, pitch: { step: 'F' as const, octave: 4 }};
  const words = {type:'update-annotation' as const, annotationId:mark.id, change:{kind:'words' as const,text:'dolce'}};
  const a = await editor.apply([pitch,words],0);
  assert.deepEqual(a.selection,[]); assert.equal(a.annotationSelection,mark.id);
  await editor.undo(1);
  const b = await editor.apply([words,pitch],2);
  assert.deepEqual(b.selection,[noteId]); assert.equal(b.annotationSelection,undefined);
});

test('aliased tied segments use their own transposition for chord input and retain compatible written spellings', async () => {
  const leaf = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Line</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="head"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note><attributes><transpose><chromatic>2</chromatic></transpose></attributes><note id="tail"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/></note></measure></part></score-partwise>');
  const project = appendScoreSource(leaf, leaf); project.occurrences[1]!.sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project), score = inspectScoreDocument(editor.documentView());
  const head = score.notes[0]!.id, tail = score.notes.at(-1)!.id;
  const chord = (noteId: string) => ({ type: 'add-chord-note' as const, noteId, input: { kind: 'pitched' as const, pitch: {step:'G' as const,octave:4} } });
  await assert.rejects(editor.apply([chord(head),chord(tail)],0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const a = {type: 'set-pitch' as const, noteId: head, pitch: {step:'E' as const,alter:-1,octave:4}};
  const b = {type: 'set-pitch' as const, noteId: tail, pitch: {step:'C' as const,alter:1,octave:4}};
  for (const [revision, pair] of [[0,[a,b]],[2,[b,a]]] as const) {
    await editor.apply(pair,revision);
    const written = inspectScoreDocument(editor.documentView()).notes;
    assert.deepEqual(written.map(n=>n.pitch),[a.pitch,b.pitch,a.pitch,b.pitch]);
    assert.ok(written.every(n=>n.midiPitch===63));
    await editor.undo(revision+1);
  }
});
