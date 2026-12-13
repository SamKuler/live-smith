import { twoNotePhrase } from '../../score/support/musicxml.js';
import { readLeafDraft as readScoreDraft } from '../../score/support/leaf-storage.js';
import { createHash } from 'node:crypto';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession } from '../../../src/storage/sessions.js';
import { changeInstrument } from '../../../src/storage/score-instruments.js';
import { saveToolArtifact } from '../../../src/storage/tool-artifacts.js';
import { createScoreDraft, listScoreDrafts, readScoreOriginal, openToolMidiScoreDraft, readScoreDraft as readScoreOwnerDraft } from '../../../src/storage/score-drafts.js';
import { createInteractiveWindowState } from '../../../src/app/tools/interactive-window-state.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { importMidiScore } from '../../../src/score/midi.js';
import type { ScoreMidiControlInspection } from '../../../src/score/midi-control-types.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { appendScoreSource, projectFromLeaf, scoreOwnerStructure } from '../../../src/score/project.js';
import { projectPitchXml } from '../../../src/score/layout-pitch.js';
import type { ToolScoreState, ToolScoreUpdate } from '../../../src/tools/score-contract.js';
import { ToolScoreOperationError } from '../../../src/app/tools/interactive-scores.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { saveMidiArtifact, readMidiArtifact } from '../../../src/storage/midi-artifacts.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import type { InteractiveAlgorithmRunner } from '../../../src/app/tools/interactive-runner.js';
import { clarinetLayoutProject, clarinetScore } from '../score/support/transposing-score.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { staffRolePosition, staffRoleProject } from '../score/support/staff-role.js';
import type { ScoreStaffRoleInspection } from '../../../src/score/staff-role-types.js';
import type { ScoreStaffTuningInspection } from '../../../src/score/staff-tuning-types.js';
import { indexScoreView } from '../../../src/score/index.js';
import { parseMusicXml } from '../../../src/score/xml.js';

async function setup(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-score-'));
  const session = await createSession(directory, { title: 'Scores', projectKey: 'set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const tool = await saveToolArtifact(directory, session.id, { actor: { kind: 'model', profileId: 'test', model: 'test' }, definition: {
    name: 'Score notes', description: 'Score fixture', inputKind: 'midi', source: 'function generate({input}) { return input; }',
    html: '<main></main>', defaults: {}, parametersSchema: { type: 'object' },
  } });
  const bytes = writeStandardMidi({ durationBeats: 4, midiFile: { version: 1, ticksPerQuarterNote: 1920, globalEvents: [{ type: 'tempo', tick: 0, microsecondsPerQuarterNote: 500000 }, { type: 'time_signature', tick: 0, numerator: 4, denominatorPower: 2, clocksPerMetronomeClick: 24, thirtySecondNotesPerQuarter: 8 }] }, tracks: [60, 48].map((pitch, index) => ({ name: `Part ${index}`, channel: index + 1, notes: [{ pitch, startTime: 0, duration: 1, velocity: 90 }] })) });
  const midi = await saveMidiArtifact(directory, session.id, { label: 'Two tracks', bytes, source: { kind: 'model', profileId: 'test', model: 'test' }, serverId: 'host', toolName: 'test', signal: createHostAbortController().signal });
  let current = true;
  const changes: ToolScoreState[] = [];
  const options = { storageDirectory: directory, sessionId: session.id, projectKey: 'set', toolArtifactId: tool.id, locale: 'en' as const,
    assertLiveSetCurrent() { if (!current) throw new Error('Set changed'); }, changed() {}, scoreChanged(value: ToolScoreState) { changes.push(value); },
    runner: { run: async (value: { input: unknown }) => value.input } as InteractiveAlgorithmRunner };
  const states: Awaited<ReturnType<typeof createInteractiveWindowState>>[] = [];
  const cleanups: Array<() => Promise<void>> = [];
  const open = async () => { const state = await createInteractiveWindowState(options); states.push(state); return state; };
  const state = await open(); await state.operate('input', { id: midi.id });
  t.after(async () => { current = true; for (const cleanup of cleanups) await cleanup(); for (const value of states) await value.close(); await rm(directory, { recursive: true, force: true }); });
  const scope = { generation: 1, toolArtifactId: tool.id }; await state.operate('scoreFrame', scope);
  const call = (method: string, params: unknown = {}) => state.operate('score', { scope, method, params });
  return { directory, session, tool, midi, bytes, state, scope, call, open, changes, cleanup(action: () => Promise<void>) { cleanups.push(action); }, switchSet() { current = false; } };
}
test('an embedded MIDI capture publishes the edited attack while preserving its original bytes',async t=>{
  const h=await setup(t), opened=await h.call('scoreOpen',{source:{kind:'midi-input',artifactRef:h.midi.id}}) as ToolScoreState;
  const note=inspectScoreDocument(opened.workspace.document).notes.find(n=>n.kind==='pitched')!;
  const changed=await h.call('scoreEdit',{...selected(opened),edits:[{type:'set-note-velocity',noteId:note.id,velocity:97}]}) as ToolScoreState;
  const saved=await h.call('scoreSaveVersion',selected(changed)) as ToolScoreState;
  assert.equal(saved.published?.documentRevision,changed.workspace.document.revision);
  const bytes=await h.state.scores.exportMidi(h.scope,selected(saved),createHostAbortController().signal);
  assert.deepEqual(performanceNotes(parseMidiPerformance(bytes)).map(n=>[n.pitch,n.velocity]),[[60,97],[48,90]]);
  const original=(await readScoreOriginal(h.directory,h.session.id,saved.draftId))!;
  assert.equal(createHash('sha256').update(original.bytes).digest('hex'),createHash('sha256').update(h.bytes).digest('hex'));
});

test('an embedded generated editor reads, writes and reopens review comments at its admitted revision',async t=>{
  const h=await setup(t),opened=await h.call('scoreOpen',{source:{kind:'midi-input',artifactRef:h.midi.id}}) as ToolScoreState;
  const note=inspectScoreDocument(opened.workspace.document).notes.find(n=>n.kind==='pitched')!;
  const added=await h.call('scoreEdit',{...selected(opened),edits:[{type:'add-review-comment',text:'Check hand',target:[{kind:'note',noteId:note.id}]}]}) as ToolScoreUpdate;
  const id=added.edit!.createdCommentIds![0]!;
  assert.equal(added.workspace.document.reviewCommentViews?.find(c=>c.id===id)?.markers[0]?.noteId,note.id);
  await assert.rejects(h.call('scoreEdit',{...selected(opened),edits:[{type:'delete-review-comment',commentId:id}]}));
  const changed=await h.call('scoreEdit',{...selected(added),edits:[{type:'update-review-comment',commentId:id,text:'Ready'}]}) as ToolScoreState;
  assert.equal(changed.workspace.document.reviewCommentViews?.[0]?.text,'Ready');
});
const selected = (state: ToolScoreState) => ({ editorId: state.editorId, draftId: state.draftId, expectedRevision: state.workspace.document.revision });
const pitch = (state: ToolScoreState, step = 'D') => [{ type: 'set-pitch', noteId: inspectScoreDocument(state.workspace.document).notes.find(note => note.kind === 'pitched')!.id, pitch: { step, octave: 4 } }];

test('embedded score edits can add a built-in part and reject a private notation preset at its current revision', async t => {
  const h = await setup(t);
  const reference = await changeInstrument(h.directory, 'score-instrument_embedded', 0, { name: 'Reduction', kind: 'pitched', clefs: [{ clef: 'treble' }, { clef: 'bass' }] }, () => {});
  const opened = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  const parts = inspectScoreDocument(opened.workspace.document).parts;
  const part = { type: 'add-part', partId: 'solo', referencePartId: parts[0]!.id, referenceStaff: 1 };
  const submit = (choice: object) => h.call('scoreEdit', { ...selected(opened), edits: [{ ...part, ...choice }] }) as Promise<ToolScoreState>;
  await assert.rejects(submit(reference), (error: unknown) =>
    error instanceof ToolScoreOperationError && error.reason instanceof Error && /instrument available to this session/.test(error.reason.message));
  const result = await submit({ presetId: 'flute' });
  assert.equal(result.workspace.document.revision, opened.workspace.document.revision + 1);
  assert.equal(inspectScoreDocument(result.workspace.document).parts.find(p => p.id === part.partId)?.name, 'Flute');
});

test('component tuning reads stay bound to the admitted frame and draft after switching Sets', async t => {
  const h = await setup(t), { owner, sourceId } = fragmentTuningProject();
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'component-tuning', document: owner });
  const before = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const position = { partId: 'P', measureIndex: 0, offset: '1', staff: 1 };
  const request = { ...selected(before), position, sourceId };
  const read = (changes = {}) => h.call('scoreStaffTuning', { ...request, ...changes }) as Promise<ScoreStaffTuningInspection>;
  const result = await read();
  assert.deepEqual(result.source, { sourceId, position });
  assert.deepEqual(result.capo, { value: 5, declaredHere: true });
  assert.equal(result.documentRevision, request.expectedRevision);
  for (const invalid of [{ editorId: 'foreign-editor' }, { draftId: '' }, { expectedRevision: result.documentRevision + 1 },
    { position: { ...position, staff: 0 } }, { edit: true }]) await assert.rejects(read(invalid));
  await assert.rejects(h.state.operate('score', { scope: { ...h.scope, generation: 2 }, method: 'scoreStaffTuning', params: request }));
  assert.equal(h.changes.length, 0);
  h.switchSet();
  assert.deepEqual(await read(), result);
  await assert.rejects(h.call('scoreEdit', { ...selected(before), sourceId, edits: [{ type: 'set-staff-tuning', position, capo: 0 }] }), ToolScoreOperationError);
  await h.call('scoreDetach', { editorId: before.editorId });
  await assert.rejects(read());
  assert.equal(h.changes.length, 0);
});

test('mounted notation drafts expose editable part events through the component API', async t => {
  const h = await setup(t);
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'notation', document: importScoreDocument(twoNotePhrase) });
  const opened = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const read = (state: ToolScoreState) => h.call('scoreMidiControls', { ...selected(state), query: {} }) as Promise<ScoreMidiControlInspection>;
  const [track] = (await read(opened)).tracks;
  assert.ok(track?.notation);
  const event = { type: 'insert-midi-control', groupId: track.groupId, trackId: track.trackId,
    tick: track.ticksPerQuarterNote, channel: track.channels[0], control: { kind: 'pitch-bend', value: -400 } };
  const saved = await h.call('scoreEdit', { ...selected(opened), edits: [event] }) as ToolScoreState;
  assert.deepEqual((await read(saved)).events.map(e => [e.tick, e.control]), [[960, event.control]]);
  await assert.rejects(read(opened), ToolScoreOperationError);
});

test('control pages stay bound to the project source, frame and draft without publishing state on failure', async t => {
  const h = await setup(t);
  const project = projectFromLeaf((await importMidiScore(h.bytes, { title: 'Keys' })).document);
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'control-source', document: project });
  const opened = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const sourceId = project.sources[0]!.id;
  const request = { ...selected(opened), sourceId, query: {} };
  const read = (input: unknown) => h.call('scoreMidiControls', input) as Promise<ScoreMidiControlInspection>;
  const page = await read(request);
  assert.equal(page.tracks.find(track => track.trackId === page.trackId)?.ticksPerQuarterNote, 1920);
  for (const input of [{ ...selected(opened), query: {} }, { ...request, draftId: 'other' }, { ...request, sourceId: 'other' }]) {
    await assert.rejects(read(input), (error: unknown) => error instanceof ToolScoreOperationError && error.scoreState === undefined);
  }
  assert.equal(h.changes.length, 0);
  const event = { type: 'insert-midi-control', groupId: page.groupId, trackId: page.trackId, channel: 1,
    tick: 1900, control: { kind: 'pitch-bend', value: -256 } };
  const saved = await h.call('scoreEdit', { ...selected(opened), sourceId, edits: [event] }) as ToolScoreState;
  const current = { ...request, ...selected(saved) };
  assert.deepEqual((await read(current)).events[0]!.control, event.control);
  await h.state.operate('scoreFrame', { ...h.scope, generation: 2 });
  await assert.rejects(read(current));
});

test('embedded staff roles read the admitted source and apply through the shared revision command', async t => {
  const h = await setup(t), { owner, sourceId } = staffRoleProject();
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'embedded-role', document: owner });
  const before = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const read = (state: ToolScoreState) => h.call('scoreStaffRole', { ...selected(state), position: staffRolePosition, sourceId }) as Promise<ScoreStaffRoleInspection>;
  const original = await read(before);
  assert.equal(original.role, 'cue');
  assert.deepEqual(original.source, { sourceId, position: staffRolePosition });
  assert.equal(h.changes.length, 0);
  const changed = await h.call('scoreEdit', {
    ...selected(before), sourceId, pitchView: original.pitchView,
    edits: [{ type: 'set-staff-role', role: 'alternate', position: original.source.position }],
  }) as ToolScoreState;
  await assert.rejects(read(before), ToolScoreOperationError);
  assert.equal((await read(changed)).role, 'alternate');
});

test('the bound editor reads an excerpt only from its visible layout and current revision',async t=>{
  const h=await setup(t),document=clarinetLayoutProject();
  const draft=await createScoreDraft(h.directory,h.session.id,{id:'excerpt-draft',document});
  const opened=await h.call('scoreOpen',{source:{kind:'score-draft',draftId:draft.id}}) as ToolScoreState;
  const layout=document.layouts![0]!,target={...selected(opened),layoutId:layout.id};
  const included=layout.partIds![0]!,hidden=scoreOwnerStructure(document).parts.find(p=>p.id!==included)!.id;
  const excerpt={first:0,last:0,partIds:[included]};
  const read=(params:unknown,scope=h.scope)=>h.state.operate('scoreExportState',{scope,params}) as Promise<ToolScoreState>;
  const result=await read({...target,excerpt});
  assert.deepEqual(inspectScoreDocument(result.workspace.document).parts.map(p=>p.id),[included]);
  await assert.rejects(read({...target,excerpt:{...excerpt,partIds:[hidden]}}));
  await assert.rejects(read({...target,excerpt,expectedRevision:999}));
  await assert.rejects(read({...target,excerpt,portable:true}));
  await assert.rejects(read({...target,excerpt},{...h.scope,generation:h.scope.generation+1}));
  const source=document.sources[0]!,nativePart=inspectScoreDocument(source.document).parts[0]!.id;
  const native=await read({...selected(opened),sourceId:source.id,excerpt:{...excerpt,partIds:[nativePart]}});
  assert.deepEqual(inspectScoreDocument(native.workspace.document).parts.map(p=>p.id),[nativePart]);
  await h.call('scoreDetach',{editorId:opened.editorId});
  await assert.rejects(read({...target,excerpt}));
  assert.equal(h.changes.length,0);
});

test('SDK operations read, edit and export exact pitch views without publishing a selected view', async t => {
  const h = await setup(t);
  const written = importScoreDocument(clarinetScore), concert = importScoreDocument(projectPitchXml(written.xml, 'concert'));
  const project = appendScoreSource(written, concert, { placement: { at: 4, shift: 0 } });
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'sdk-pitch-draft', document: project });
  const first = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const target = selected(first), [writtenSource, concertSource] = project.sources;
  const read = (options: Record<string, unknown> = {}) => h.call('scoreSourceView', { ...target, ...options }) as Promise<ToolScoreState>;
  const exportView = (options: Record<string, unknown> = {}) => h.state.operate('scoreExportState', { scope: h.scope, params: { ...target, ...options } }) as Promise<ToolScoreState>;
  const notes = (state: ToolScoreState) => inspectScoreDocument(state.workspace.document).notes.filter(note => note.kind === 'pitched');
  assert.equal(first.workspace.document.pitchView, 'written');
  assert.deepEqual(notes(first).map(note => [note.pitch!.step, note.midiPitch]), [['D', 60], ['D', 60]]);
  const origin = await read({ sourceId: writtenSource!.id });
  assert.equal(origin.workspace.document.pitchView, 'written');
  assert.equal((await read({ sourceId: concertSource!.id })).workspace.document.pitchView, 'concert');
  const full = await read({ pitchView: 'concert' });
  assert.deepEqual(notes(full).map(note => [note.pitch!.step, note.midiPitch]), [['C', 60], ['C', 60]]);
  assert.deepEqual(await read(), first);
  for (const portable of [false, true]) {
    const output = await exportView({ pitchView: 'concert', layoutId: 'full-score', ...(portable ? { portable: true } : {}) });
    assert.equal(output.workspace.document.pitchView, 'concert');
    assert.deepEqual(notes(output).map(note => [note.pitch!.step, note.midiPitch]), [['C', 60], ['C', 60]]);
  }
  for (const invalid of [{ pitchView: 'sounding' }, { expectedRevision: target.expectedRevision + 1 }, { draftId: 'foreign-draft' }, { editorId: 'foreign-editor' }]) {
    await assert.rejects(read(invalid)); await assert.rejects(exportView(invalid));
  }
  assert.equal(h.changes.length, 0);
  const local = await h.call('scoreEdit', { ...target, pitchView: 'concert', sourceId: writtenSource!.id, edits: pitch(origin) }) as ToolScoreState;
  assert.equal(local.workspace.document.pitchView, 'concert');
  assert.deepEqual(notes(local).map(note => [note.pitch!.step, note.midiPitch]), [['D', 62]]);
  const published = h.changes.at(-1)!;
  assert.equal(published.workspace.sourceId, undefined);
  assert.equal(published.workspace.document.pitchView, 'written');
  assert.deepEqual(notes(published).map(note => [note.pitch!.step, note.midiPitch]), [['E', 62], ['D', 60]]);
  const edited = await h.call('scoreEdit', { ...selected(published), edits: [{ type: 'set-pitch', noteId: notes(published)[1]!.id, pitch: { step: 'F', octave: 4 } }] }) as ToolScoreState;
  const secondLocal = await h.call('scoreSourceView', { ...selected(edited), sourceId: concertSource!.id }) as ToolScoreState;
  assert.deepEqual(notes(secondLocal).map(note => [note.pitch!.step, note.midiPitch]), [['E', 63]]);
  assert.equal(notes(secondLocal)[0]!.pitch!.alter, -1);
});

test('SDK project arrangements require the full score and undo a batch with its generated IDs', async t => {
  const h = await setup(t), document = clarinetLayoutProject();
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'arrangement', document });
  const opened = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const first = opened.workspace.occurrences![0]!;
  const edits = [
    { type: 'split-occurrence', occurrenceId: first.id, at: '2' },
    { type: 'copy-project-range', start: '2', end: '4', at: '6' },
  ];
  for (const scope of [{ sourceId: first.sourceId }, { layoutId: document.layouts![0]!.id }]) {
    await assert.rejects(h.call('scoreEdit', { ...selected(opened), ...scope, edits }), ToolScoreOperationError);
  }
  const changed = await h.call('scoreEdit', { ...selected(opened), edits }) as ToolScoreState;
  assert.equal(changed.workspace.document.revision, opened.workspace.document.revision + 1);
  const lane = changed.workspace.occurrences!.filter(item => item.sourceId === first.sourceId);
  assert.deepEqual(lane.map(item => [item.at, item.sourceStart, item.sourceEnd]),
    [['0', '0', '2'], ['2', '2', '4'], ['6', '2', '4']]);
  const undo = await h.call('scoreHistory', { ...selected(changed), direction: 'undo' }) as ToolScoreState;
  assert.deepEqual(undo.workspace.occurrences, opened.workspace.occurrences);
  const redo = await h.call('scoreHistory', { ...selected(undo), direction: 'redo' }) as ToolScoreState;
  assert.deepEqual(redo.workspace.occurrences, changed.workspace.occurrences);
});

test('SDK score reads select a named layout without changing the base score state', async t => {
  const h = await setup(t), document = clarinetLayoutProject();
  const boundaryPart = scoreOwnerStructure(document).parts[1]!;
  document.layouts!.push({ id: 'low-wind', name: 'Low wind', partIds: [boundaryPart.id] });
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'sdk-layout-pitch', document });
  const opened = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const request = { ...selected(opened), layoutId: document.layouts![0]!.id };
  const read = await h.call('scoreSourceView', request) as ToolScoreState;
  const projected = inspectScoreDocument(read.workspace.document);
  assert.equal(read.workspace.document.pitchView, 'written');
  assert.deepEqual(projected.notes.flatMap(note => note.pitch ? [[note.pitch.step, note.midiPitch]] : []), [['D', 60]]);
  const exported = await h.state.operate('scoreExportState', { scope: h.scope, params: request }) as ToolScoreState;
  assert.deepEqual(exported.workspace.document, read.workspace.document);
  const edge = { ...request, layoutId: 'low-wind' };
  const fallback = await h.call('scoreSourceView', edge) as ToolScoreState;
  assert.equal(fallback.workspace.document.pitchView, 'concert');
  assert.deepEqual(inspectScoreDocument(fallback.workspace.document).notes.flatMap(note => note.pitch ? [[note.pitch.octave, note.midiPitch]] : []), [[0, 12]]);
  await assert.rejects(h.call('scoreSourceView', { ...edge, pitchView: 'written' }));
  await assert.rejects(h.call('scoreSourceView', { ...request, sourceId: document.sources[0]!.id }));
  assert.equal(h.changes.length, 0);
  assert.equal(opened.workspace.document.pitchView, 'concert');
  assert.deepEqual(await h.call('scoreSourceView', selected(opened)), opened);
});

test('SDK page overrides follow the selected layout and revision through preview and export', async t => {
  const h = await setup(t), document = clarinetLayoutProject();
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'sdk-pages', document });
  const opened = await h.call('scoreOpen', { source: { kind: 'score-draft', draftId: draft.id } }) as ToolScoreState;
  const layout = document.layouts![0]!, pageOverrides = [
    { pageNumber: 2, paper: 'a3', orientation: 'landscape', margins: { left: 15, top: 10, right: 15, bottom: 10 } },
  ];
  const edited = await h.call('scoreEdit', { ...selected(opened), edits: [
    { type: 'set-layout', layout: { ...layout, frontMatter: { cover: true }, pageOverrides } },
  ] }) as ToolScoreState;
  const request = { ...selected(edited), layoutId: layout.id };
  const preview = await h.call('scoreSourceView', request) as ToolScoreState;
  const print = (params: unknown) => h.state.operate('scoreExportState', { scope: h.scope, params }) as Promise<ToolScoreState>;
  assert.deepEqual(preview.workspace.document.pageOverrides, pageOverrides);
  assert.deepEqual((await print(request)).workspace.document.pageOverrides, pageOverrides);
  assert.equal((await print(selected(edited))).workspace.document.pageOverrides, undefined);
  const excerpt = await print({ ...request, excerpt: { first: 0, last: 0, partIds: layout.partIds } });
  assert.equal(excerpt.workspace.document.pageOverrides, undefined);
  assert.equal(excerpt.workspace.document.frontMatter, undefined);
  const cleared = await h.call('scoreEdit', { ...selected(edited), edits: [{ type: 'set-layout', layout }] }) as ToolScoreState;
  await assert.rejects(print(request));
  assert.equal((await print({ ...selected(cleared), layoutId: layout.id })).workspace.document.pageOverrides, undefined);
});

test('SDK layout exports retain only their visible generated relations and playback metadata',async t=>{
  const h=await setup(t),opened=await h.call('scoreOpen',{source:{kind:'midi-input',artifactRef:h.midi.id}}) as ToolScoreState;
  const native=inspectScoreDocument(opened.workspace.document).notes.filter(n=>n.kind==='pitched');
  const project=await h.call('scoreEdit',{...selected(opened),edits:[{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:8}]}]}) as ToolScoreState;
  const sourceId=project.workspace.sources![0]!.id;
  let current=await h.call('scoreEdit',{...selected(project),sourceId,edits:native.flatMap((note,i)=>[
    {type:'set-note-velocity',noteId:note.id,velocity:i===0?111:73},
    {type:'set-note-release-velocity',noteId:note.id,releaseVelocity:i===0?0:99},
  ])}) as ToolScoreState;
  current=await h.call('scoreSourceView',selected(current)) as ToolScoreState;
  const exportView=(state:ToolScoreState,extra={})=>h.state.operate('scoreExportState',{scope:h.scope,params:{...selected(state),...extra}}) as Promise<ToolScoreState>;
  assert.deepEqual((await exportView(current)).workspace.document,current.workspace.document);
  const partId=inspectScoreDocument(current.workspace.document).parts[0]!.id;
  current=await h.call('scoreEdit',{...selected(current),edits:[{type:'set-layout',layout:{id:'one',name:'One',partIds:[partId]}}]}) as ToolScoreState;
  const before=await readScoreOwnerDraft(h.directory,h.session.id,current.draftId),original=await readScoreOriginal(h.directory,h.session.id,current.draftId),changes=structuredClone(h.changes);
  const target={...selected(current),layoutId:'one'};
  const canonical=await h.call('scoreSourceView',target) as ToolScoreState;
  for(const portable of [false,true]) {
    const result=await exportView(current,{layoutId:'one',...(portable?{portable:true}:{})});
    const xml=parseMusicXml(result.workspace.document.xml,true),index=indexScoreView(result.workspace.document,true);
    assert.deepEqual(index.view.parts.map(p=>p.id),[partId]);
    assert.ok(result.workspace.document.generatedSymbolIds!.length>0);
    assert.ok(result.workspace.document.generatedSymbolIds!.every(id=>xml.getElementById(id)));
    const ties=index.view.annotations.filter(a=>a.kind==='tie');assert.equal(ties.length,1);assert.equal(ties[0]!.generated,true);
    const ids=index.view.notes.filter(n=>n.kind==='pitched').map(n=>n.id).sort();assert.equal(ids.length,2);
    assert.deepEqual(Object.keys(result.workspace.document.noteVelocities!).sort(),ids);
    assert.deepEqual(Object.values(result.workspace.document.noteVelocities!),[111,111]);
    assert.deepEqual(Object.keys(result.workspace.document.noteReleaseVelocities!).sort(),ids);
    assert.deepEqual(Object.values(result.workspace.document.noteReleaseVelocities!),[0,0]);
    assert.deepEqual(Object.keys(result.workspace.document.soundTieSources!).sort(),ids);
    const {xml:_xml,...metadata}=result.workspace.document,{xml:_canonicalXml,...expected}=canonical.workspace.document;
    assert.deepEqual(metadata,expected);
    (result.workspace.document.generatedSymbolIds as string[]).length=0;Object.assign(result.workspace.document.noteVelocities!,{[ids[0]!]:1});
    Object.assign(result.workspace.document.noteReleaseVelocities!,{[ids[0]!]:127});
    assert.deepEqual((await h.call('scoreSourceView',target) as ToolScoreState).workspace.document,canonical.workspace.document);
  }
  const full=await exportView(current,{layoutId:'full-score'});
  const canonicalFull=await h.call('scoreSourceView',{...selected(current),layoutId:'full-score'}) as ToolScoreState;
  assert.deepEqual(full.workspace.document,canonicalFull.workspace.document);
  assert.deepEqual(new Set(Object.values(full.workspace.document.noteReleaseVelocities!)),new Set([0,99]));
  assert.ok(full.workspace.document.generatedSymbolIds!.length>canonical.workspace.document.generatedSymbolIds!.length);
  const source=await h.call('scoreSourceView',{...selected(current),sourceId}) as ToolScoreState;
  assert.equal(source.workspace.document.generatedSymbolIds,undefined);
  assert.deepEqual(inspectScoreDocument(source.workspace.document).notes.filter(n=>n.kind==='pitched').map(n=>n.id),native.map(n=>n.id));
  assert.deepEqual(await readScoreOwnerDraft(h.directory,h.session.id,current.draftId),before);
  assert.deepEqual(await readScoreOriginal(h.directory,h.session.id,current.draftId),original);assert.deepEqual(h.changes,changes);
  assert.deepEqual((await h.call('scoreState',{editorId:current.editorId}) as ToolScoreState).workspace,current.workspace);
});

test('SDK layout exports isolate visible source fingering addresses from sibling parts',async t=>{
  const h=await setup(t),{owner,sourceId,displayId}=fragmentTuningProject();
  const document=appendScoreSource(owner,importScoreDocument(twoNotePhrase));
  const parts=scoreOwnerStructure(document).parts;
  document.layouts=[{id:'guitar',name:'Guitar',partIds:[parts[0]!.id]},{id:'other',name:'Other',partIds:[parts[1]!.id]}];
  const draft=await createScoreDraft(h.directory,h.session.id,{id:'sdk-fingering-layout',document});
  const opened=await h.call('scoreOpen',{source:{kind:'score-draft',draftId:draft.id}}) as ToolScoreState;
  const before=await readScoreOwnerDraft(h.directory,h.session.id,draft.id);
  for(const layoutId of ['guitar','other']) {
    const input={...selected(opened),layoutId};
    const canonical=await h.call('scoreSourceView',input) as ToolScoreState;
    const read=()=>h.state.operate('scoreExportState',{scope:h.scope,params:input}) as Promise<ToolScoreState>;
    const output=await read();assert.deepEqual(output.workspace.document,canonical.workspace.document);
    if(layoutId==='guitar') {
      assert.equal(output.workspace.document.sourceFingerings![displayId]!.sourceId,sourceId);
      output.workspace.document.sourceFingerings![displayId]!.localNoteId='unrelated';
      assert.deepEqual((await read()).workspace.document,canonical.workspace.document);
    } else assert.equal(output.workspace.document.sourceFingerings,undefined);
  }
  const source=await h.call('scoreSourceView',{...selected(opened),sourceId}) as ToolScoreState;
  assert.equal(source.workspace.document.sourceFingerings,undefined);
  assert.deepEqual(await readScoreOwnerDraft(h.directory,h.session.id,draft.id),before);assert.equal(h.changes.length,0);
  assert.deepEqual((await h.call('scoreState',{editorId:opened.editorId}) as ToolScoreState).workspace,opened.workspace);
});

test('MIDI capture preserves complete bytes, shares owner, persists edits and reopens after successful close', async t => {
  const h = await setup(t), source = { kind: 'midi-input', artifactRef: h.midi.id };
  const [first, second] = await Promise.all([h.call('scoreOpen', { source }), h.call('scoreOpen', { source })]) as ToolScoreState[];
  assert.equal(first!.editorId, second!.editorId);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, first!.draftId))!.bytes, Buffer.from(h.bytes));
  const doc = (await readScoreDraft(h.directory, h.session.id, first!.draftId)).document;
  const midi = doc.groups.find(group => group.kind === 'midi');
  assert.ok(midi);
  assert.equal(midi.performance.tracks.length, 3);
  assert.equal(midi.performance.ticksPerQuarterNote, 1920);
  const edited = await h.call('scoreEdit', { ...selected(first!), edits: pitch(first!) }) as ToolScoreUpdate;
  assert.ok(edited.edit?.selection?.length); assert.ok(h.changes.every(value => !Object.hasOwn(value, 'edit')));
  await h.call('scoreDetach', { editorId: first!.editorId });
  const resumed = await h.call('scoreOpen', { source }) as ToolScoreState;
  assert.equal(resumed.workspace.document.revision, 1); assert.equal(resumed.workspace.canUndo, true);
  await h.state.close();
  const reopened = await h.open(); await reopened.operate('scoreFrame', h.scope);
  const list = await reopened.operate('score', { scope: h.scope, method: 'scoreDrafts', params: {} }) as Array<{ draftId: string }>;
  assert.equal(list[0]!.draftId, first!.draftId);
  const same = await reopened.operate('score', { scope: h.scope, method: 'scoreOpen', params: { source } }) as ToolScoreState;
  assert.equal(same.draftId, first!.draftId); assert.equal(same.workspace.document.xml, edited.workspace.document.xml);
});

test('result captures remain independent from Run/Save MIDI and fresh copies allocate inside the storage transaction', async t => {
  const h = await setup(t); const result = await h.state.operate('run', {}) as { resultId: string };
  const source = { kind: 'midi-result' as const, resultId: result.resultId };
  const first = await h.call('scoreOpen', { source }) as ToolScoreState;
  const captured = await readScoreDraft(h.directory, h.session.id, first.draftId);
  const original = await readScoreOriginal(h.directory, h.session.id, first.draftId);
  const options = { source, toolGroupId: h.tool.version.groupId, toolArtifactId: h.tool.id, projectKey: 'set', fresh: true };
  const copies = await Promise.all(['capture-a', 'capture-b'].map(id => openToolMidiScoreDraft(h.directory, h.session.id,
    { ...options, capture: { id, document: captured.document, original: { name: original!.metadata.name, mediaType: 'audio/midi', bytes: original!.bytes } } })));
  assert.deepEqual(copies.map(value => value!.summary.toolSource!.copyNumber).sort(), [2, 3]);
  const retry = await openToolMidiScoreDraft(h.directory, h.session.id, { ...options, capture: { id: 'capture-a', document: captured.document, original: { name: original!.metadata.name, mediaType: 'audio/midi', bytes: original!.bytes } } });
  assert.equal(retry!.summary.toolSource!.copyNumber, 2);
  const newResult = await h.state.operate('run', {}) as { resultId: string };
  assert.notEqual(newResult.resultId, result.resultId);
  assert.equal((await h.call('scoreOpen', { source }) as ToolScoreState).draftId, first.draftId);
  await assert.rejects(h.call('scoreOpen', { source, fresh: true }));
  assert.deepEqual((await readMidiArtifact(h.directory, h.session.id, h.midi.id)).bytes, h.bytes);
});

test('failed saves retain accepted revisions, close can retry offline after Set changes, frame identity never grants Live authority', async t => {
  const h = await setup(t), first = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  const restore = interceptStoredWrites(t, { beforeWrite({ key }) { if (key.includes('/drafts/')) throw new Error('Disk unavailable'); } });
  let failed: ToolScoreState;
  try {
    await assert.rejects(h.call('scoreEdit', { ...selected(first), edits: pitch(first) }), error => {
      assert.ok(error instanceof ToolScoreOperationError); failed = error.scoreState!; return true;
    });
    assert.equal(failed!.saveState, 'unsaved'); assert.equal(failed!.workspace.document.revision, 1);
    await assert.rejects(h.state.close());
    h.switchSet();
    await assert.rejects(h.call('scoreEdit', { ...selected(failed!), edits: pitch(failed!) }));
    const bytes = await h.state.scores.exportMidi(h.scope, selected(failed!), createHostAbortController().signal);
    assert.ok(bytes.length);
  } finally { restore(); }
  const saved = await h.call('scoreSave', selected(failed!)) as ToolScoreState;
  assert.equal(saved.saveState, 'saved');
  await assert.rejects(h.call('scoreSave', { ...selected(saved), grant: true }));
  await h.state.operate('scoreFrame', { ...h.scope, generation: 2 });
  await assert.rejects(h.call('scoreState', { editorId: first.editorId }));
  await h.state.close();
  assert.equal((await readScoreDraft(h.directory, h.session.id, first.draftId)).document.revision, 1);
});

test('unknown capture acknowledgement reuses its reserved draft ID, and publication preserves the capture metadata', async t => {
  const h = await setup(t), source = { kind: 'midi-input', artifactRef: h.midi.id };
  let interrupted = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!interrupted && writes.some(write => write.key.includes('/drafts/'))) { interrupted = true; throw new Error('Lost acknowledgement'); }
  } });
  try { await assert.rejects(h.call('scoreOpen', { source, fresh: true })); } finally { restore(); }
  const pending = await listScoreDrafts(h.directory, h.session.id); assert.equal(pending.length, 1);
  const resumed = await h.call('scoreOpen', { source, fresh: true }) as ToolScoreState;
  assert.equal(resumed.draftId, pending[0]!.id); assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
  const published = await h.call('scoreSaveVersion', selected(resumed)) as ToolScoreState;
  const artifact = await h.call('scoreOpen', { source: { kind: 'score-artifact', artifactRef: published.published!.artifactRef } }) as ToolScoreState;
  assert.equal(artifact.editorId, resumed.editorId);
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, resumed.draftId)).summary.toolSource, pending[0]!.toolSource);
  await assert.rejects(h.call('scoreOpen', { source: { kind: 'score-draft', draftId: resumed.draftId }, sessionId: h.session.id }));
  await assert.rejects(h.call('scoreDrafts', { toolGroupId: h.tool.version.groupId }));
  await assert.rejects(h.call('scoreSave', { ...selected(resumed), editorId: 'editor-unknown' }));
  const other = await createSession(h.directory, { title: 'Other', projectKey: 'set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const original = await readScoreDraft(h.directory, h.session.id, resumed.draftId);
  await createScoreDraft(h.directory, other.id, { id: 'foreign-draft', document: original.document });
  await assert.rejects(h.call('scoreOpen', { source: { kind: 'score-draft', draftId: 'foreign-draft' } }));
});

test('closing several owners saves all before closing any, keeping the first owner editable after a later failure', async t => {
  const h = await setup(t), source = { kind: 'midi-input', artifactRef: h.midi.id };
  const first = await h.call('scoreOpen', { source }) as ToolScoreState;
  const second = await h.call('scoreOpen', { source, fresh: true }) as ToolScoreState;
  const restore = interceptStoredWrites(t, { beforeWrite({ key }) { if (key.includes(`/drafts/${second.draftId}.jsonl`)) throw new Error('Disk unavailable'); } });
  try {
    await assert.rejects(h.call('scoreEdit', { ...selected(second), edits: pitch(second) }));
    await assert.rejects(h.state.close());
    const changed = await h.call('scoreEdit', { ...selected(first), edits: pitch(first) }) as ToolScoreState;
    assert.equal(changed.workspace.document.revision, 1); assert.equal(changed.saveState, 'saved');
  } finally { restore(); }
  await h.state.close();
  assert.equal((await readScoreDraft(h.directory, h.session.id, second.draftId)).document.revision, 1);
});

test('UTF-8 admission accepts one exact 1 MiB edit batch and rejects one byte more without splitting revisions', async t => {
  const { toolOperationJson, TOOL_RPC_BYTES } = await import('../../../src/tools/score-contract.js');
  const h = await setup(t), initial = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  const noteId = inspectScoreDocument(initial.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const edits = [{ type: 'set-lyric', noteId, verse: '1', text: '' }];
  const params = { ...selected(initial), edits };
  const room = TOOL_RPC_BYTES - Buffer.byteLength(toolOperationJson('scoreEdit', params));
  edits[0]!.text = '中🎵'.repeat(Math.floor(room / 7)) + 'a'.repeat(room % 7);
  assert.equal(Buffer.byteLength(toolOperationJson('scoreEdit', params)), TOOL_RPC_BYTES);
  const tooLarge = { ...params, edits: [{ ...edits[0]!, text: edits[0]!.text + 'a' }] };
  await assert.rejects(h.call('scoreEdit', tooLarge), /1 MiB/);
  assert.equal((await h.call('scoreState', { editorId: initial.editorId }) as ToolScoreState).workspace.document.revision, 0);
  const accepted = await h.call('scoreEdit', params) as ToolScoreState;
  assert.equal(accepted.workspace.document.revision, 1);
  assert.equal((await readScoreDraft(h.directory, h.session.id, initial.draftId)).document.revision, 1);
});

test('retiring a frame during persistence preserves its already accepted edit and rejects later old-frame requests', async t => {
  const { interceptStoredMutationSetup } = await import('../../storage/support/sqlite-fault-test-helpers.js');
  const h = await setup(t), initial = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  let activated: Promise<unknown> | undefined;
  const hook = interceptStoredMutationSetup(t, key => key.includes(`/drafts/${initial.draftId}.jsonl`), () => {
    h.state.scores.retire(); activated = h.state.operate('scoreFrame', { ...h.scope, generation: 2 });
  });
  const completed = await h.call('scoreEdit', { ...selected(initial), edits: pitch(initial) }) as ToolScoreState;
  assert.ok(hook.fired()); hook.restore(); await activated;
  assert.equal(completed.saveState, 'saved'); assert.equal(completed.workspace.document.revision, 1);
  await assert.rejects(h.call('scoreState', { editorId: initial.editorId }));
  const reopened = await h.state.operate('score', { scope: { ...h.scope, generation: 2 }, method: 'scoreOpen', params: { source: { kind: 'score-draft', draftId: initial.draftId } } }) as ToolScoreState;
  assert.equal(reopened.workspace.canUndo, true);
});

test('first draft owner is registered only after asynchronous source reads pass current authority', async t => {
  const { createInteractiveScores } = await import('../../../src/app/tools/interactive-scores.js');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const { withStorageTransaction } = await import('../../../src/storage/persistence.js');
  const { setImmediate } = await import('node:timers/promises');
  const h = await setup(t);
  const imported = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  await createScoreDraft(h.directory, h.session.id, { id: 'unbound-source', document: (await readScoreDraft(h.directory, h.session.id, imported.draftId)).document });
  let current = true, authorizations = 0;
  const started = Promise.withResolvers<void>();
  const scores = createInteractiveScores({ storageDirectory: h.directory, sessionId: h.session.id, projectKey: 'set',
    state: h.state.snapshot, language: () => 'en', changed() {}, assertLiveSetCurrent() { if (!current) throw new Error('Set changed'); },
    async authorize() { if (!current) throw new Error('Set changed'); if (++authorizations === 2) started.resolve(); },
  });
  h.cleanup(() => scores.close()); await scores.activate(h.scope);
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const gate = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; }); await held.promise;
  const opening = scores.operation(h.scope, 'scoreOpen', { source: { kind: 'score-draft', draftId: 'unbound-source' } });
  const outcome = opening.then(value => ({ value }), error => ({ error }));
  await started.promise; await setImmediate(); current = false; release.resolve(); await gate;
  assert.ok('error' in await outcome);
  assert.equal(scores.hasOwners, false);
  await assert.rejects(scores.operation(h.scope, 'scoreOpen', { source: { kind: 'score-draft', draftId: 'unbound-source' } }), /Set changed/);
  current = true;
  const admitted = await scores.operation(h.scope, 'scoreOpen', { source: { kind: 'score-draft', draftId: 'unbound-source' } }) as ToolScoreState;
  current = false;
  assert.equal((await scores.operation(h.scope, 'scoreSave', selected(admitted)) as ToolScoreState).saveState, 'saved');
});

test('host frame identity rejects an old edit whose authorization completes after reconnect repeats generation one', async t => {
  const { createInteractiveScores } = await import('../../../src/app/tools/interactive-scores.js');
  const h = await setup(t), initial = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  let admissionGate: Promise<void> | undefined;
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const scores = createInteractiveScores({ storageDirectory: h.directory, sessionId: h.session.id, projectKey: 'set',
    state: h.state.snapshot, language: () => 'en', changed() {}, assertLiveSetCurrent() {},
    async authorize() { if (admissionGate) { started.resolve(); await admissionGate; } },
  });
  h.cleanup(() => scores.close()); await scores.activate(h.scope);
  const opened = await scores.operation(h.scope, 'scoreOpen', { source: { kind: 'score-draft', draftId: initial.draftId } }) as ToolScoreState;
  admissionGate = release.promise;
  const stale = scores.operation(h.scope, 'scoreEdit', { ...selected(opened), edits: pitch(opened) });
  const outcome = stale.then(value => ({ value }), error => ({ error }));
  await started.promise; scores.retire(); await scores.activate(h.scope);
  const rebound = await scores.operation(h.scope, 'scoreOpen', { source: { kind: 'score-draft', draftId: initial.draftId } }) as ToolScoreState;
  admissionGate = undefined; release.resolve();
  assert.ok('error' in await outcome);
  assert.equal((await readScoreDraft(h.directory, h.session.id, initial.draftId)).document.revision, 0);
  const current = await scores.operation(h.scope, 'scoreEdit', { ...selected(rebound), edits: pitch(rebound) }) as ToolScoreState;
  assert.equal(current.workspace.document.revision, 1);
});

test('private clipboard operations respect owner and frame lifetime', async t => {
  const h = await setup(t);
  const owner = await h.call('scoreOpen', { source: { kind: 'midi-input', artifactRef: h.midi.id } }) as ToolScoreState;
  const noteId = inspectScoreDocument(owner.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const params = { ...selected(owner), noteIds: [noteId], anchorNoteId: noteId };
  await assert.rejects(h.call('clipboard_prepare', params));
  const privateCall = (method: string, value: unknown) => h.state.operate('scoreClipboard', { scope: h.scope, method, params: value });
  const result = await privateCall('clipboard_prepare', params) as { text: string };
  assert.ok(result.text);
  const target = { partId: inspectScoreDocument(owner.workspace.document).parts[0]!.id, measureIndex: 1, offset: '0', voice: '2', staff: 1 };
  const inspected = await privateCall('clipboard_inspect', { ...selected(owner), text: result.text, target }) as { anchorLane: string; lanes: Array<{ id: string }> };
  assert.equal(inspected.lanes[0]!.id, inspected.anchorLane);
  await assert.rejects(privateCall('clipboard_inspect', { ...selected(owner), text: '🎼'.repeat(262144), target }), /1 MiB/);
  assert.equal((await h.call('scoreState', { editorId: owner.editorId }) as ToolScoreState).workspace.document.revision, owner.workspace.document.revision);
  await h.call('scoreDetach', { editorId: owner.editorId });
  await assert.rejects(privateCall('clipboard_cut', params));
  await assert.rejects(privateCall('clipboard_prepare', params));
});


test('shared score edits preserve source identities and omit feedback for structure-only batches', async t => {
  const h = await setup(t), source = { kind: 'midi-input', artifactRef: h.midi.id };
  const first = await h.call('scoreOpen', { source }) as ToolScoreState;
  const second = await h.call('scoreOpen', { source }) as ToolScoreState;
  const before = (await readScoreDraft(h.directory, h.session.id, first.draftId)).document;
  const ids = inspectScoreDocument(before).parts.map(part => part.id);
  const changed = await h.call('scoreEdit', { ...selected(first), edits: [
    { type: 'set-part-name', partId: ids[0], name: 'Lead' },
    { type: 'set-part-abbreviation', partId: ids[0], abbreviation: 'Ld.' },
    { type: 'reorder-parts', partIds: [...ids].reverse() },
  ] }) as ToolScoreUpdate;
  assert.equal(changed.edit, undefined); assert.equal(changed.workspace.document.revision, 1);
  assert.deepEqual(inspectScoreDocument(changed.workspace.document).parts.map(part => part.id), [...ids].reverse());
  const after = (await readScoreDraft(h.directory, h.session.id, first.draftId)).document;
  const { xml: _beforeXml, revision: _beforeRevision, ...beforeSource } = before;
  const { xml: _afterXml, revision: _afterRevision, ...afterSource } = after;
  assert.deepEqual(afterSource, beforeSource);
  assert.deepEqual(await exportScoreMidi(after), await exportScoreMidi(before));
  assert.ok(h.changes.every(value => !Object.hasOwn(value, 'edit')));
  await assert.rejects(h.call('scoreEdit', { ...selected(second), edits: [{ type: 'set-part-name', partId: ids[0], name: 'Stale' }] }));
  const mixed = await h.call('scoreEdit', { ...selected(changed), edits: [...pitch(changed), { type: 'set-part-name', partId: ids[0], name: 'Solo' }] }) as ToolScoreUpdate;
  assert.ok(mixed.edit?.selection?.length);
});

test('the embedded editor resolves native word IDs across a long part layout and scopes writes to its owner',async t=>{
  const h=await setup(t);
  const measures=Array.from({length:128},(_,i)=>`<measure number="${i+1}">${i?'':'<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}<direction><direction-type><words id="cue-${i}">Cue ${i}</words></direction-type></direction><note><rest/><duration>4</duration></note></measure>`).join('');
  const leaf=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Violin</part-name></score-part></part-list><part id="P">'+measures+'</part></score-partwise>');
  const project=projectFromLeaf(leaf); const layout={id:'desk',name:'Desk'};project.layouts=[layout];
  const draft=await createScoreDraft(h.directory,h.session.id,{id:'long-part-layout',document:project});
  const open=await h.call('scoreOpen',{source:{kind:'score-draft',draftId:draft.id}}) as ToolScoreState;
  const read=async(state:ToolScoreState)=>await h.call('scoreSourceView',{...selected(state),layoutId:'desk'}) as ToolScoreState;
  const before=await read(open);
  const ref=Object.values(before.workspace.document.layoutWords!.visible!).find(word=>word.annotationId==='cue-127')!;
  assert.deepEqual(ref,{sourceId:project.sources[0]!.id,annotationId:'cue-127'});
  const edits=[{type:'set-layout',layout:{...layout,hiddenWords:[ref]}}];
  await assert.rejects(h.call('scoreEdit',{...selected(open),sourceId:ref.sourceId,edits}));
  const next=await h.call('scoreEdit',{...selected(open),edits}) as ToolScoreState;
  const named=await read(next);
  assert.equal(named.workspace.document.layoutWords!.hidden[0]!.text,'Cue 127');
  assert.equal(Object.keys(named.workspace.document.layoutWords!.visible!).length,127);
  assert.equal(next.workspace.document.layoutWords,undefined);
  t.diagnostic('128-measure scoreSourceView JSON bytes '+Buffer.byteLength(JSON.stringify(named))+
    ', word metadata '+Buffer.byteLength(JSON.stringify(named.workspace.document.layoutWords)));
  h.switchSet();await assert.rejects(h.call('scoreEdit',{...selected(next),edits:[{type:'set-layout',layout}]}));
  assert.deepEqual((await read(next)).workspace.document,named.workspace.document);
});

test('the embedded score command edits the admitted draft in one revision and rejects replay at the stale revision', async t => {
  const h = await setup(t);
  const draft = await createScoreDraft(h.directory,h.session.id,{id:'retrograde',document:importScoreDocument(twoNotePhrase)});
  const opened = await h.call('scoreOpen',{source:{kind:'score-draft',draftId:draft.id}}) as ToolScoreState;
  const args = {...selected(opened),edits:[{type:'retrograde-events',noteIds:['first','last']}]};
  const changed = await h.call('scoreEdit',args) as ToolScoreState;
  assert.equal(changed.workspace.document.revision,opened.workspace.document.revision+1);
  assert.equal(inspectScoreDocument(changed.workspace.document).notes.find(n=>n.id==='last')!.at,'0');
  await assert.rejects(h.call('scoreEdit',args), (error: unknown) =>
    error instanceof ToolScoreOperationError && error.reason instanceof Error && /revision/i.test(error.reason.message));
});
