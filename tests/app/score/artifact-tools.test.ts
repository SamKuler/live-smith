import { midiGroup } from '../../score/support/performance.js';
import { readLeafDraft as readScoreDraft, readLeafArtifact as readScoreArtifact, openLeafArtifactDraft as openScoreArtifactDraft } from '../../score/support/leaf-storage.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Validator, type Schema } from '@cfworker/json-schema';
import { strToU8, zipSync } from 'fflate';
import { runAgentLoop } from '../../../src/agent/loop.js';
import { createScoreArtifactToolset, scoreArtifactTools, scoreArtifactView } from '../../../src/app/score/artifact-tools.js';
import { createSessionArtifactToolset } from '../../../src/app/session/session-artifact-tools.js';
import { createSessionToolRuntime } from '../../../src/app/tools/tool-runtime.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { DEFAULT_SCORE_PAGE } from '../../../src/score/layouts.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { importScoreFile } from '../../../src/score/files.js';
import { importMidiScore } from '../../../src/score/midi.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { appendScoreSource, projectFromLeaf, scoreOwnerStructure } from '../../../src/score/project.js';
import type { ScoreAnnotation } from '../../../src/score/annotation-types.js';
import type { ScoreMidiControlInspection } from '../../../src/score/midi-control-types.js';
import type { ScoreStaffRoleInspection } from '../../../src/score/staff-role-types.js';
import type { ScoreStaffTuningInspection } from '../../../src/score/staff-tuning-types.js';
import type { ScoreEdit, ScoreNote, WrittenPitch } from '../../../src/score/types.js';
import { createSession, deleteSession, setSessionArchived } from '../../../src/storage/sessions.js';
import { listScoreArtifacts, readScoreArtifact as readOwnerArtifact, readScoreArtifactOriginal, saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { listScoreDrafts, saveScoreDraft } from '../../../src/storage/score-drafts.js';
import { deleteStoredSessionArtifacts } from '../../../src/storage/delete-artifacts.js';
import { listStoredEntries } from '../../../src/storage/sqlite.js';
import { routedClipPitchedScore, routedPitchedMidi, routedPitchedXml } from '../../score/support/pitched-instrument-input.js';
import { annotatedScore, twoNotePhrase } from '../../score/support/musicxml.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { boundaryRange, rangeBoundaryScore } from '../../score/support/instrument-range.js';
import { linkedStaffScore } from '../../score/support/layout-selection.js';
import { staffRoleXml } from './support/staff-role.js';
import { clarinetLayoutProject, clarinetScore } from './support/transposing-score.js';
import { endTrack, event, midiBytes, midiText, noteTrack } from '../../attachments/support/midi-test-helpers.js';
import { deviceParameterFixture } from '../../live/support/device-parameter-fixture.js';
import { interceptStoredMutationSetup, interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';

async function setup(t: test.TestContext) {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'score-authoring-'));
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, { title: 'Music', projectKey: 'set', scope: { kind: 'selection', identity: 'set', label: 'Set' }, editScopes: [] });
  const controller = createHostAbortController();
  let current = true;
  const input = { storageDirectory, sessionId: session.id, projectKey: 'set', signal: controller.signal,
    actor: { kind: 'model' as const, profileId: 'profile', model: 'composer' }, assertLiveSetCurrent() { if (!current) throw new Error('Set changed'); } };
  const tools = createScoreArtifactToolset(input);
  const call = (name: string, args: unknown) => tools.callTool({ id: 'call', name, arguments: JSON.stringify(args) });
  const save = (args: unknown = { label: 'Theme', xml: annotatedScore }) => call('save_score_artifact', args);
  const inspect = (artifactRef: string, section = 'summary', page: Record<string, unknown> = {}) => call('inspect_score_artifact', { artifactRef, section, ...page });
  return { input, tools, call, save, inspect, controller, invalidate: () => { current = false; } };
}
test('model note inspection and immutable revision saves share the native attack override',async t=>{
  const h=await setup(t),original=(await h.save()).artifacts![0]!.id;
  const save=await h.save({revisionOf:original,expectedRevision:0,edits:[{type:'set-note-velocity',noteId:'chord',velocity:67}]});
  assert.equal(save.failed,undefined,save.content);
  const version=save.artifacts![0]!.id;
  const field=async(id:string)=>JSON.parse((await h.inspect(id,'notes')).content).notes.find((n:{id:string})=>n.id==='chord').attackVelocity;
  assert.equal(await field(original),null);assert.equal(await field(version),67);
  const reset=await h.save({revisionOf:version,expectedRevision:1,edits:[{type:'set-note-velocity',noteId:'chord',velocity:null}]});
  assert.equal(await field(reset.artifacts![0]!.id),null);
});

test('a named part reports the same native attack in concert and written notation',async t=>{
  const h=await setup(t),project=clarinetLayoutProject();
  const first=await saveScoreArtifact(h.input.storageDirectory,h.input.sessionId,{label:'Clarinets',document:project,source:{kind:'editor'}});
  const page=async(id:string,pitchView:string)=>JSON.parse((await h.inspect(id,'notes',{layoutId:'solo',pitchView})).content).notes[0];
  const visible=await page(first.id,'concert');assert.equal(visible.pitch.step,'C');
  const saved=await h.save({revisionOf:first.id,expectedRevision:0,pitchView:'concert',edits:[{type:'set-note-velocity',noteId:visible.id,velocity:105},{type:'set-note-release-velocity',noteId:visible.id,releaseVelocity:0}]});
  assert.equal(saved.failed,undefined,saved.content);
  const result=await page(saved.artifacts![0]!.id,'written');assert.deepEqual([result.pitch.step,result.attackVelocity,result.releaseVelocity],['D',105,0]);
});

test('the artifact save endpoint publishes a replacement written head with identical music and a detached review',async t=>{
  const h=await setup(t);
  const xml='<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>';
  const original=(await h.save({label:'Identity',xml})).artifacts![0]!.id;
  const mark=await h.save({revisionOf:original,expectedRevision:0,edits:[{type:'add-review-comment',text:'Old head',target:[{kind:'note',noteId:'a'}]}]});
  const before=mark.artifacts![0]!.id,changed=await h.save({revisionOf:before,expectedRevision:1,edits:[
    {type:'delete-note',noteId:'a'},{type:'set-pitch',noteId:'a',pitch:{step:'C',octave:4}}
  ]});
  assert.equal(changed.failed,undefined,changed.content);
  const after=changed.artifacts![0]!.id;assert.notEqual(after,before);
  const old=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,before),next=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,after);
  assert.equal(old.document.xml,next.document.xml);assert.equal(next.document.revision,2);
  assert.equal(old.document.reviewComments?.[0]?.anchors[0]?.kind,'note');assert.equal(next.document.reviewComments?.[0]?.anchors[0]?.kind,'detached');
});
test('model pages read every review comment and revise the exact immutable score under the Session grant',async t=>{
  const h=await setup(t),initial=(await h.save()).artifacts![0]!.id;
  const edits=Array.from({length:10},(_,i)=>({type:'add-review-comment',text:String(i)+'🎵'.repeat(2046),target:[{kind:'note',noteId:'chord'}]}));
  const result=await h.save({revisionOf:initial,expectedRevision:0,edits});assert.ok(!result.failed,result.content);
  const id=result.artifacts![0]!.id,created=JSON.parse(result.content).createdCommentIds as string[];assert.equal(created.length,10);
  const resolved=await h.save({revisionOf:id,expectedRevision:1,edits:[{type:'update-review-comment',commentId:created[0],resolution:'resolved'}]});
  assert.equal(resolved.failed,undefined,resolved.content);const resolvedId=resolved.artifacts![0]!.id;
  let offset:number|undefined=0;const seen=new Set<string>();
  do {const page=JSON.parse((await h.inspect(resolvedId,'review-comments',{offset,limit:10})).content);
    for(const c of page.reviewComments){assert.equal(c.position.noteId,'chord');assert.equal(c.status,'visible');assert.equal(c.resolution,c.id===created[0]?'resolved':'open');seen.add(c.id);}offset=page.nextOffset;
  }while(offset!==undefined);
  assert.deepEqual(seen,new Set(created));
  const foreign=await setup(t);assert.equal((await foreign.inspect(id,'review-comments')).failed,true);
  const resolutionEdit={type:'update-review-comment',commentId:created[0],resolution:'open'};
  assert.equal((await foreign.save({revisionOf:resolvedId,expectedRevision:2,edits:[resolutionEdit]})).failed,true);
  assert.equal((await h.save({revisionOf:resolvedId,expectedRevision:1,edits:[resolutionEdit]})).invalidArguments,true);
  const same=await h.save({revisionOf:resolvedId,expectedRevision:2,edits:[{...resolutionEdit,resolution:'resolved'}]});
  assert.equal(JSON.parse(same.content).unchanged,true);assert.equal(same.artifacts![0]!.id,resolvedId);
  const reopened=await h.save({revisionOf:resolvedId,expectedRevision:2,edits:[resolutionEdit]});assert.equal(reopened.failed,undefined,reopened.content);
  assert.equal(JSON.parse((await h.inspect(reopened.artifacts![0]!.id,'review-comments',{limit:1})).content).reviewComments[0].resolution,'open');
  assert.equal((await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,resolvedId)).document.reviewComments?.[0]?.resolution,'resolved');
  assert.equal(JSON.parse((await h.inspect(initial,'review-comments')).content).total,0);
  const updated=await h.save({revisionOf:id,expectedRevision:1,edits:[{type:'update-review-comment',commentId:created[0],text:'new'}]});assert.ok(!updated.failed,updated.content);
  const old=await openScoreArtifactDraft(h.input.storageDirectory,h.input.sessionId,id);
  assert.deepEqual(old.document.reviewComments?.map(c=>c.id),created);
  const unchanged=await h.save({revisionOf:updated.artifacts![0]!.id,expectedRevision:2,edits:[{type:'update-review-comment',commentId:created[0],text:'new'}]});
  assert.equal(JSON.parse(unchanged.content).unchanged,true);
});
const pitchEdit = (step: WrittenPitch['step'] = 'G', noteId = 'melody'): ScoreEdit => ({ type: 'set-pitch', noteId, pitch: { step, octave: 4 } });

test('model lyric flow revises one inspected project source and preserves the immutable original artifact',async t=>{
  const h=await setup(t), leaf=importScoreDocument(annotatedScore), project=appendScoreSource(leaf,leaf), sourceId=project.sources[0]!.id;
  const word = inspectScoreDocument(leaf).annotations.find(mark => mark.kind === 'words')!;
  project.layouts = [{id:'desk',name:'Desk',hiddenWords:[{sourceId,annotationId:word.id}]}];
  const artifact=await saveScoreArtifact(h.input.storageDirectory,h.input.sessionId,{document:project,label:'Voices',source:{kind:'editor'}});
  const original=JSON.parse((await h.inspect(artifact.id,'notes',{sourceId})).content);
  const note=original.notes.find((n:{kind:string})=>n.kind==='pitched');
  const edit={type:'flow-lyrics',target:{kind:'selection',noteIds:[note.id]},verses:[{verse:'3',text:'歌'},{verse:'4',text:'song'}]};
  const args={revisionOf:artifact.id,expectedRevision:original.documentRevision,edits:[edit]};
  assert.equal((await h.save(args)).invalidArguments,true);
  const saved=await h.save({...args,sourceId});assert.equal(saved.failed,undefined,saved.content);
  const reopened = await readOwnerArtifact(h.input.storageDirectory,h.input.sessionId,saved.artifacts![0]!.id);
  assert.deepEqual(reopened.document.layouts,project.layouts);
  const lyrics=async(id:string,source:string)=>JSON.parse((await h.inspect(id,'annotations',{sourceId:source})).content).annotations.filter((a:{kind:string;verse:string})=>a.kind==='lyric'&&['3','4'].includes(a.verse));
  assert.equal((await lyrics(saved.artifacts![0]!.id,sourceId)).length,2);
  assert.equal((await lyrics(artifact.id,sourceId)).length,0);assert.equal((await lyrics(saved.artifacts![0]!.id,project.sources[1]!.id)).length,0);
});

test('model tuning reads expose native positions and respect layout and Session ownership', async t => {
  const h = await setup(t), { owner, sourceId } = fragmentTuningProject();
  const project = appendScoreSource(owner, importScoreDocument(clarinetScore), { placement: { at: 0, shift: 0 } });
  const [guitar, wind] = scoreOwnerStructure(project).parts;
  project.layouts = [{ id: 'guitar-layout', name: 'Guitar', partIds: [guitar!.id] }, { id: 'wind-layout', name: 'Wind', partIds: [wind!.id] }];
  const { storageDirectory, sessionId } = h.input;
  const artifact = await saveScoreArtifact(storageDirectory, sessionId, { document: project, label: 'Tuning in a project', source: { kind: 'editor' } });
  const id = artifact.id, position = { partId: guitar!.id, measureIndex: 0, offset: '0', staff: 1 };
  const args = { position, layoutId: 'guitar-layout', pitchView: 'concert', limit: 2 };
  const result = await h.inspect(id, 'staff-tuning', args);
  assert.equal(result.failed, undefined, result.content);
  const page = JSON.parse(result.content) as { tuning: ScoreStaffTuningInspection; total: number; nextOffset?: number };
  const native = { partId: 'P', measureIndex: 0, offset: '1', staff: 1 };
  assert.deepEqual(page.tuning.source, { sourceId, position: native });
  assert.deepEqual(page.tuning.position, position);
  assert.equal(page.tuning.documentRevision, project.revision);
  assert.equal(page.tuning.pitchView, 'concert');
  assert.equal(page.total, 6);
  assert.equal(page.nextOffset, 2);
  assert.deepEqual(page.tuning.capo, { value: 5, declaredHere: true });
  const source = JSON.parse((await h.inspect(id, 'staff-tuning', { position: native, sourceId })).content);
  assert.deepEqual(source.tuning.source, page.tuning.source);
  assert.deepEqual(source.tuning.strings.slice(0, 2), page.tuning.strings);
  const alternate = await h.inspect(id, 'staff-tuning', { ...args, position: { ...position, offset: '1/2' } });
  assert.equal(alternate.failed, undefined, alternate.content);
  assert.notEqual(alternate.progressKey, result.progressKey);
  const equivalent = await h.inspect(id, 'staff-tuning', { ...args, position: { staff: 1, offset: '0/3', measureIndex: 0, partId: guitar!.id } });
  assert.equal(equivalent.progressKey, result.progressKey);
  const inspection = new Validator(scoreArtifactTools[1]!.function.parameters as Schema);
  assert.equal(inspection.validate({ artifactRef: id, section: 'staff-tuning', ...args }).valid, true);
  for (const invalid of [
    { layoutId: args.layoutId }, { ...args, sourceId }, { ...args, limit: 257 },
    { ...args, position: { ...position, voice: '1' } }, { ...args, position: { ...position, offset: 0 } },
  ]) {
    assert.equal(inspection.validate({ artifactRef: id, section: 'staff-tuning', ...invalid }).valid, false);
    assert.equal((await h.inspect(id, 'staff-tuning', invalid)).invalidArguments, true);
  }
  for (const invalid of [{ ...args, layoutId: 'wind-layout' }, { position: native, sourceId: 'foreign' }]) {
    assert.equal((await h.inspect(id, 'staff-tuning', invalid)).invalidArguments, true);
  }
  assert.equal((await h.inspect(id, 'notes', { position })).invalidArguments, true);
  const other = await createSession(storageDirectory, { title: 'Other', projectKey: 'set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const foreign = createScoreArtifactToolset({ ...h.input, sessionId: other.id });
  assert.equal((await foreign.callTool({ id: 'read', name: 'inspect_score_artifact', arguments: JSON.stringify({ artifactRef: id, section: 'staff-tuning', ...args }) })).failed, true);
  const edit = { type: 'set-staff-tuning', position: page.tuning.source.position, capo: 0 };
  const sourceScope = { sourceId: page.tuning.source.sourceId };
  const save = (edits: typeof edit[], view = {}) => h.save({ revisionOf: id, expectedRevision: project.revision, edits, ...view });
  assert.equal((await save([edit])).invalidArguments, true);
  assert.equal((await save([{ ...edit, position }], sourceScope)).invalidArguments, true);
  assert.equal((await save([edit], { sourceId: 'foreign' })).invalidArguments, true);
  const unchanged = await save([{ ...edit, capo: 5 }], sourceScope);
  assert.equal(unchanged.failed, undefined, unchanged.content);
  assert.equal(JSON.parse(unchanged.content).unchanged, true);
  const revised = await save([edit], sourceScope);
  assert.equal(revised.failed, undefined, revised.content);
  const next = JSON.parse((await h.inspect(revised.artifacts![0]!.id, 'staff-tuning', { position: native, sourceId })).content);
  assert.deepEqual(next.tuning.capo, { value: 0, declaredHere: true });
  assert.deepEqual(JSON.parse((await h.inspect(id, 'staff-tuning', { position: native, sourceId })).content).tuning, source.tuning);
});

test('model saves project tuning and equivalent TAB edits together from inspected coordinates', async t => {
  const h = await setup(t), { storageDirectory, sessionId } = h.input;
  const { owner, sourceId, localNoteId } = fragmentTuningProject();
  owner.occurrences.push({ id: 'whole', sourceId, at: '2' });
  const layoutId = 'guitar-layout', pitchView = 'concert';
  owner.layouts = [{ id: layoutId, name: 'Guitar', partIds: [scoreOwnerStructure(owner).parts[0]!.id] }];
  const bytes = Buffer.from(owner.sources[0]!.document.xml);
  const first = await saveScoreArtifact(storageDirectory, sessionId, { document: owner, label: 'Guitar', source: { kind: 'editor' },
    original: { name: 'Guitar.musicxml', mediaType: 'application/vnd.recordare.musicxml+xml', bytes } });

  const page = async (id: string, section: string, args?: Record<string, unknown>) => {
    const result = await h.inspect(id, section, args);
    assert.equal(result.failed, undefined, result.content);
    return JSON.parse(result.content);
  };
  const notes = async (id: string, source?: string): Promise<(ScoreNote & { offset: string })[]> =>
    (await page(id, 'notes', source ? { sourceId: source, pitchView } : { pitchView })).notes.filter((note: ScoreNote) => note.kind === 'pitched');
  const beforeNotes = await notes(first.id);
  assert.deepEqual(beforeNotes.map(note => [note.at, note.midiPitch]), [['0', 62], ['2', 62]]);
  const crop = beforeNotes[0]!, whole = beforeNotes[1]!;
  const { partId, measureIndex, offset, staff } = crop;
  const tuningQuery = { position: { partId, measureIndex, offset, staff }, layoutId, pitchView };
  const tuning = async (id: string): Promise<ScoreStaffTuningInspection> => (await page(id, 'staff-tuning', tuningQuery)).tuning;
  const before = await tuning(first.id);
  const beforeNative = await page(first.id, 'xml', { sourceId });
  assert.deepEqual(before.source, { sourceId, position: { partId: 'P', measureIndex: 0, offset: '1', staff: 1 } });
  assert.deepEqual(before.capo, { value: 5, declaredHere: true });

  const edits: ScoreEdit[] = [
    { type: 'set-staff-tuning', position: before.position, capo: 2 },
    { type: 'set-tab', noteId: crop.id, string: 2, fret: 0 },
    { type: 'set-tab', noteId: whole.id, string: 2, fret: 2 },
  ];
  const request = { revisionOf: first.id, expectedRevision: before.documentRevision, pitchView: before.pitchView };
  const saved = await h.save({ ...request, edits });
  assert.equal(saved.failed, undefined, saved.content);
  const id = saved.artifacts![0]!.id;
  const after = await tuning(id);
  assert.equal(after.documentRevision, before.documentRevision + 1);
  assert.equal(after.pitchView, pitchView);
  assert.deepEqual(after.position, before.position);
  assert.deepEqual(after.source, before.source);
  assert.deepEqual(after.capo, { value: 2, declaredHere: true });
  assert.deepEqual(after.strings[1], { string: 2, pitch: { step: 'B', octave: 3 }, effectiveOpen: 61, declaredHere: false });
  assert.deepEqual((await notes(id, sourceId)).map(note => [note.id, note.midiPitch, note.tab]), [[localNoteId, 61, { string: 2, fret: 2 }]]);
  assert.deepEqual((await notes(id)).map(note => [note.id, note.midiPitch, note.tab]),
    [[crop.id, 61, { string: 2, fret: 0 }], [whole.id, 61, { string: 2, fret: 2 }]]);
  const sources = await page(id, 'sources'), occurrences = await page(id, 'occurrences');
  assert.deepEqual(sources.sources.map((source: { id: string }) => source.id), [sourceId]);
  assert.deepEqual(occurrences.occurrences, owner.occurrences.map(occurrence => ({ ...occurrence, at: occurrence.at ?? '0' })));
  assert.deepEqual(JSON.parse(saved.content).artifacts[0].version, { groupId: first.id, number: 2, derivedFromId: first.id });

  const versions = await listScoreArtifacts(storageDirectory, sessionId);
  assert.deepEqual(versions.artifacts.map(artifact => artifact.id).sort(), [first.id, id].sort());
  const rejected = await h.save({ ...request, edits: [edits[0], edits[1], { type: 'set-tab', noteId: whole.id, string: 2, fret: 5 }] });
  assert.equal(rejected.invalidArguments, true, rejected.content);
  assert.deepEqual(await listScoreArtifacts(storageDirectory, sessionId), versions);
  assert.deepEqual(await tuning(first.id), before);
  assert.deepEqual(await notes(first.id), beforeNotes);
  assert.deepEqual(await page(first.id, 'xml', { sourceId }), beforeNative);
  for (const artifactId of [first.id, id]) {
    assert.deepEqual(await readScoreArtifactOriginal(storageDirectory, sessionId, artifactId), { metadata: first.original, bytes });
  }
});

test('model tuning pages enumerate a wide imported staff within the item budget', async t => {
  const h = await setup(t), lines = 256;
  const strings = Array.from({ length: lines }, (_, index) => `<staff-tuning line="${index + 1}"><tuning-step>E</tuning-step><tuning-alter>0.125</tuning-alter><tuning-octave>4</tuning-octave></staff-tuning>`).join('');
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>Wide TAB</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>${lines}</staff-lines>${strings}</staff-details></attributes></measure></part></score-partwise>`;
  const id = (await h.save({ label: 'Wide TAB', xml })).artifacts![0]!.id;
  const position = { partId: 'P', measureIndex: 0, offset: '0', staff: 1 };
  const items = [], pages = [];
  let offset: number | undefined = 0;
  do {
    const result = await h.inspect(id, 'staff-tuning', { position, limit: lines, offset });
    assert.equal(result.failed, undefined, result.content);
    const page = JSON.parse(result.content);
    pages.push(page); items.push(...page.tuning.strings);
    assert.equal(page.total, lines);
    assert.equal(page.paginationUnit, 'items');
    assert.deepEqual(page.tuning.source, { position });
    assert.ok(Array.from(JSON.stringify(page.tuning.strings)).length <= 16384);
    if (page.nextOffset !== undefined) assert.ok(page.nextOffset > offset!);
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.ok(pages.length > 1);
  assert.deepEqual(items, Array.from({ length: lines }, (_, index) => ({ string: index + 1, pitch: { step: 'E', octave: 4, alter: 0.125 }, effectiveOpen: 64.125, declaredHere: true })));
  assert.equal((await h.inspect(id, 'staff-tuning', { position, offset: lines + 1 })).invalidArguments, true);
});

test('model tuning edits save a new immutable artifact and retain the exact original file', async t => {
  const h = await setup(t), { storageDirectory, sessionId } = h.input;
  const bytes = Buffer.from(annotatedScore), document = importScoreFile(bytes, 'Guitar.musicxml');
  const first = await saveScoreArtifact(storageDirectory, sessionId, { document, label: 'Guitar', source: { kind: 'editor' },
    original: { name: 'Guitar.musicxml', mediaType: 'application/vnd.recordare.musicxml+xml', bytes } });
  const position = { partId: 'P1', measureIndex: 1, offset: '0', staff: 1 };
  const before = JSON.parse((await h.inspect(first.id, 'staff-tuning', { position })).content).tuning;
  const edits = [{ type: 'set-staff-tuning', position, strings: [{ string: 1, pitch: { step: 'E', alter: -1, octave: 4 } }], capo: 0 }];
  const save = (args = {}) => h.save({ revisionOf: first.id, expectedRevision: before.documentRevision, edits, ...args });
  assert.equal((await save({ expectedRevision: before.documentRevision + 1 })).invalidArguments, true);
  const result = await save();
  assert.equal(result.failed, undefined, result.content);
  const id = result.artifacts![0]!.id;
  assert.notEqual(id, first.id);
  const after = JSON.parse((await h.inspect(id, 'staff-tuning', { position })).content).tuning;
  assert.equal(after.documentRevision, before.documentRevision + 1);
  assert.deepEqual(after.strings[0], { string: 1, pitch: { step: 'E', octave: 4, alter: -1 }, effectiveOpen: 63, declaredHere: true });
  assert.deepEqual(after.capo, { value: 0, declaredHere: true });
  assert.deepEqual(JSON.parse((await h.inspect(first.id, 'staff-tuning', { position })).content).tuning, before);
  assert.equal((await readScoreArtifact(storageDirectory, sessionId, id)).artifact.version.derivedFromId, first.id);
  assert.deepEqual(await readScoreArtifactOriginal(storageDirectory, sessionId, id), { metadata: first.original, bytes });
});

test('model notation pages and revision edits agree on explicit and default pitch views', async t => {
  const h = await setup(t), created = await h.save({ label: 'Clarinet', xml: clarinetScore });
  const id = created.artifacts![0]!.id;
  const written = await h.inspect(id, 'notes'), concert = await h.inspect(id, 'notes', { pitchView: 'concert' });
  const native = JSON.parse(written.content), visible = JSON.parse(concert.content);
  assert.equal(native.pitchView, 'written');
  assert.equal(visible.pitchView, 'concert');
  assert.equal(native.notes[0].id, visible.notes[0].id);
  assert.deepEqual([native.notes[0].pitch.step, visible.notes[0].pitch.step, visible.notes[0].midiPitch], ['D', 'C', 60]);
  assert.notEqual(written.progressKey, concert.progressKey);
  for (const section of ['annotations', 'directions', 'parts', 'tuplets', 'declarations']) {
    const page = JSON.parse((await h.inspect(id, section, { pitchView: 'concert' })).content);
    assert.equal(page.pitchView, 'concert');
    if (section === 'declarations') assert.equal(page.declarations.find((item: { kind: string }) => item.kind === 'key-signature').value.fifths, 0);
  }
  const xml = await h.inspect(id, 'xml', { pitchView: 'concert' }), portable = await h.inspect(id, 'xml', { layoutId: 'full-score', pitchView: 'concert' });
  const xmlPage = JSON.parse(xml.content), portablePage = JSON.parse(portable.content);
  assert.equal(xmlPage.pitchView, visible.pitchView);
  assert.deepEqual(inspectScoreDocument({ xml: xmlPage.xml }).notes[0]!.pitch, visible.notes[0].pitch);
  assert.equal(portablePage.pitchView, visible.pitchView);
  assert.equal(portablePage.layoutId, 'full-score');
  assert.notEqual(xml.progressKey, portable.progressKey);
  assert.equal((await h.inspect(id, 'notes', { pitchView: 'invalid' })).invalidArguments, true);
  assert.equal((await h.save({ label: 'Clarinet', xml: clarinetScore, pitchView: 'concert' })).invalidArguments, true);
  for (const pitchView of ['concert', undefined] as const) {
    const revision = await h.save({ revisionOf: id, expectedRevision: visible.documentRevision, pitchView, edits: [pitchEdit('C', visible.notes[0].id)] });
    assert.equal(revision.failed, undefined, revision.content);
    const next = JSON.parse((await h.inspect(revision.artifacts![0]!.id, 'notes')).content);
    assert.deepEqual([next.notes[0].pitch.step, next.notes[0].midiPitch], pitchView === 'concert' ? ['D', 60] : ['C', 58]);
    assert.equal(!!JSON.parse(revision.content).unchanged, pitchView === 'concert');
  }
});

test('model notation pages distinguish concert key changes generated by a transposition change', async t => {
  const h = await setup(t);
  const xml = clarinetScore.replace('</measure></part>', `</measure><measure number="2">
    <attributes><transpose><diatonic>0</diatonic><chromatic>0</chromatic></transpose></attributes>
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>
    </measure></part>`);
  const created = await h.save({ label: 'Clarinet doubles', xml }), id = created.artifacts![0]!.id;
  const native = JSON.parse((await h.inspect(id, 'declarations')).content), concert = JSON.parse((await h.inspect(id, 'declarations', { pitchView: 'concert' })).content);
  type Key = { id: string; kind: string; generated?: boolean; measureIndex: number; value: { fifths: number } };
  const keys = (page: { declarations: Key[] }) => page.declarations.filter(declaration => declaration.kind === 'key-signature');
  assert.equal(keys(native).length, 1);
  assert.equal(keys(concert)[0]!.id, keys(native)[0]!.id);
  assert.deepEqual(keys(concert).map(({ measureIndex, value, generated }) => [measureIndex, value.fifths, generated]), [[0, 0, undefined], [1, 2, true]]);
});

test('model score revisions insert shared measures through the public command schema', async t => {
  const h=await setup(t),original=createScoreDocument({title:'Measures',parts:[{id:'P',name:'Keys',presetId: 'treble-staff'}],measures:2,meter:{beats:3,beatType:4}});
  const saved=await h.save({label:'Measures',xml:original.xml}),first=saved.artifacts![0]!.id;
  const result=await h.save({revisionOf:first,expectedRevision:0,edits:[{type:'insert-measures',partId:'P',staff:1,voice:'2',beforeMeasureIndex:1,count:2}]});
  assert.equal(result.failed,undefined,result.content);
  const changed=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,result.artifacts![0]!.id);
  assert.deepEqual(inspectScoreDocument(changed.document).parts[0]!.measures.map(measure=>[measure.at,measure.duration]),[['0','3'],['3','3'],['6','3'],['9','3']]);
  assert.equal((await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,first)).document.xml,original.xml);
});

test('new and empty scores publish exact model artifacts and share their list summary without creating drafts', async t => {
  const h = await setup(t), saved = await h.save();
  assert.equal(saved.failed, undefined, saved.content);
  const id = saved.artifacts![0]!.id;
  const { artifact, document } = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, id);
  assert.equal(document.revision, 0); assert.deepEqual(artifact.source, h.input.actor);
  assert.deepEqual(JSON.parse(saved.content).artifacts, [scoreArtifactView(artifact)]);
  const catalog = await createSessionArtifactToolset(h.input).callTool({ id: 'list', name: 'list_session_artifacts', arguments: '{}' });
  assert.deepEqual(JSON.parse(catalog.content), [{ ...scoreArtifactView(artifact), defaultForWork: true }]);
  const empty = createScoreDocument({ title: 'Empty', parts: [{ id: 'P1', name: 'Keys', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const result = await h.save({ label: 'Empty', xml: empty.xml });
  assert.equal(result.failed, undefined, result.content); assert.equal(JSON.parse(result.content).artifacts[0].noteCount, 0);
  assert.deepEqual(await listScoreDrafts(h.input.storageDirectory, h.input.sessionId), []);
});

test('movement bars address saved controlling groups across all parts, independent of a private draft and original file', async t => {
  const h = await setup(t), { storageDirectory, sessionId } = h.input;
  const xml = routedPitchedXml.replaceAll('<measure number="2">', '<measure number="1">');
  const original = await saveScoreArtifact(storageDirectory, sessionId, {
    document: importScoreDocument(xml), label: 'Duet', source: { kind: 'editor' },
    original: { name: 'Duet.musicxml', mediaType: 'application/vnd.recordare.musicxml+xml', bytes: Buffer.from(xml) },
  });
  const draft = await openScoreArtifactDraft(storageDirectory, sessionId, original.id);
  const editor = await createScoreEditor(draft.document);
  const human = await editor.apply([pitchEdit('B', 'fl-two')], 0);
  await saveScoreDraft(storageDirectory, sessionId, draft.summary.id, { document: human.document, expectedRevision: 0 });
  const page = async (offset: number) => {
    const read = await h.inspect(original.id, 'movement-bars', { offset, limit: 1 });
    assert.ok(!read.failed, read.content);
    return JSON.parse(read.content);
  };
  const start = await page(0), end = await page(start.nextOffset);
  assert.equal(start.total, 2);
  assert.deepEqual([...start.bars, ...end.bars], [{ index: 0, label: '1' }, { index: 1, label: '1' }]);
  assert.equal(end.nextOffset, undefined);
  const movement = { artifactRef: original.id, expectedRevision: end.documentRevision, first: end.bars[0].index, last: end.bars[0].index };
  const saved = await h.save({ label: '  Finale  ', movement });
  assert.ok(!saved.failed, saved.content);
  const { artifact, document } = await readScoreArtifact(storageDirectory, sessionId, saved.artifacts![0]!.id);
  assert.deepEqual(artifact.version, { groupId: artifact.id, number: 1 });
  assert.equal(artifact.label, 'Finale');
  assert.equal(artifact.title, 'Finale');
  assert.equal(document.revision, 0);
  assert.equal(await readScoreArtifactOriginal(storageDirectory, sessionId, artifact.id), undefined);
  const score = inspectScoreDocument(document);
  assert.deepEqual(score.parts.map(part => part.measures.length), [1, 1]);
  assert.deepEqual(score.notes.flatMap(note => note.pitch ? [note.pitch.step] : []), ['F', 'A']);
  assert.deepEqual((await readScoreDraft(storageDirectory, sessionId, draft.summary.id)).document, human.document);
  assert.deepEqual((await readScoreArtifactOriginal(storageDirectory, sessionId, original.id))?.bytes, Buffer.from(xml));
});

test('movement joins validate both source IDs against the project revision and keep creation separate from edits', async t => {
  const h = await setup(t), { storageDirectory, sessionId } = h.input;
  const leaf = importScoreDocument(twoNotePhrase), project = appendScoreSource(leaf, leaf);
  const initial = await saveScoreArtifact(storageDirectory, sessionId, { document: project, label: 'Duo', source: { kind: 'editor' } });
  const sourceId = project.sources[1]!.id;
  const edited = await h.save({ revisionOf: initial.id, expectedRevision: 0, sourceId, edits: [pitchEdit('G', 'first')] });
  assert.ok(!edited.failed, edited.content);
  const artifactRef = edited.artifacts![0]!.id;
  const read = await h.inspect(artifactRef, 'movement-bars', { sourceId });
  assert.ok(!read.failed, read.content);
  const expectedRevision = JSON.parse(read.content).documentRevision;
  const left = { artifactRef, expectedRevision, sourceId }, append = { ...left, sourceId: project.sources[0]!.id };
  const movement = { ...left, append }, label = 'Together';
  const locked = createScoreArtifactToolset({ ...h.input, revisionOf: artifactRef });
  assert.equal((await locked.callTool({ name: 'save_score_artifact', id: 'locked', arguments: JSON.stringify({ label, movement }) })).invalidArguments, true);
  for (const scope of [{}, { sourceId, layoutId: 'full-score' }, { sourceId, pitchView: 'written' }, { sourceId, limit: 257 }])
    assert.equal((await h.inspect(artifactRef, 'movement-bars', scope)).invalidArguments, true);
  for (const invalid of [
    { ...movement, expectedRevision: 0 }, { ...movement, append: { ...append, expectedRevision: 0 } },
    { ...movement, append: left }, { ...movement, append: { ...append, sourceId: 'missing' } },
    { ...movement, sourceId: undefined }, { ...movement, append: { ...append, sessionId } },
    { ...movement, append: { ...append, artifactRef: '../other' } }, { ...movement, first: 0 }, { ...movement, last: 0 },
    { ...left, first: 0, last: 1 }, { ...left, first: 0 }, { ...left, first: 0, last: 0.5 },
  ]) assert.equal((await h.save({ label, movement: invalid })).invalidArguments, true, JSON.stringify(invalid));
  for (const extra of [{ xml: twoNotePhrase }, { revisionOf: artifactRef }, { edits: [pitchEdit()], expectedRevision }])
    assert.equal((await h.save({ label, movement, ...extra })).invalidArguments, true);
  assert.equal((await listScoreArtifacts(storageDirectory, sessionId)).artifacts.length, 2);
  const saved = await h.save({ label, movement });
  assert.ok(!saved.failed, saved.content);
  const { document } = await readScoreArtifact(storageDirectory, sessionId, saved.artifacts![0]!.id);
  assert.deepEqual(inspectScoreDocument(document).notes.flatMap(n => n.pitch ? [n.pitch.step] : []), ['G', 'D', 'C', 'D']);
});

test('shared command schema rejects injected fields and mutually exclusive save shapes before storage', async t => {
  const h = await setup(t);
  const schema = new Validator(scoreArtifactTools[0]!.function.parameters as Schema);
  const valid = { edits: [pitchEdit()], expectedRevision: 0, revisionOf: 'source' };
  assert.ok(schema.validate(valid).valid);
  for (const args of [
    { ...valid, xml: annotatedScore }, { ...valid, actor: h.input.actor }, { ...valid, sessionId: 'other' },
    ...[-1,128,4.5,'42'].map(releaseVelocity=>({...valid,edits:[{type:'set-note-release-velocity',noteId:'chord',releaseVelocity}]})),
    { ...valid, edits:[{type:'set-note-release-velocity',noteId:'chord',releaseVelocity:45,velocity:1}] },
    { ...valid, midi: {} }, { ...valid, path: '/tmp/score.xml' }, { ...valid, approved: true },
    { ...valid, expectedRevision: 0.5 }, { ...valid, edits: [{ ...pitchEdit(), bypass: true }] },
    { ...valid, edits: [] }, { label: 'New', xml: annotatedScore, revisionOf: 'source' },
  ]) {
    assert.equal(schema.validate(args).valid, false);
    assert.equal((await h.save(args)).invalidArguments, true);
  }
  assert.equal((await h.save({ edits: [pitchEdit()], expectedRevision: 0 })).invalidArguments, true);
  assert.equal((await h.save({ label: ' ', xml: annotatedScore })).invalidArguments, true);
  assert.equal((await h.save({ label: 'Bad', xml: '<broken' })).invalidArguments, true);
  assert.equal((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.length, 0);
});

test('exact-source locking, expected revisions and batched edits preserve immutable branches independently of human drafts', async t => {
  const h = await setup(t), first = (await h.save()).artifacts![0]!.id;
  const source = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, first);
  const draft = await openScoreArtifactDraft(h.input.storageDirectory, h.input.sessionId, first);
  const editor = await createScoreEditor(draft.document);
  const human = (await editor.apply([pitchEdit('A')], 0)).document;
  await saveScoreDraft(h.input.storageDirectory, h.input.sessionId, draft.summary.id, { document: human, expectedRevision: 0 });
  const locked = createScoreArtifactToolset({ ...h.input, revisionOf: first });
  const save = (args: unknown) => locked.callTool({ id: 'edit', name: 'save_score_artifact', arguments: JSON.stringify(args) });
  assert.equal((await save({ label: 'Replacement', xml: annotatedScore })).invalidArguments, true);
  assert.equal((await save({ edits: [pitchEdit()], expectedRevision: 0, revisionOf: 'different' })).invalidArguments, true);
  assert.equal((await save({ edits: [pitchEdit()], expectedRevision: 1 })).invalidArguments, true);
  assert.equal((await save({ edits: [pitchEdit('G', 'absent')], expectedRevision: 0 })).invalidArguments, true);
  assert.equal((await save({ edits: [pitchEdit('G'), pitchEdit('G', 'absent')], expectedRevision: 0 })).invalidArguments, true);
  assert.equal((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.length, 1);
  const notes = JSON.parse((await h.inspect(first, 'notes')).content).notes as Array<{ id: string }>;
  const changed = await save({ expectedRevision: 0, edits: [pitchEdit('G', notes[0]!.id), { type: 'set-lyric', noteId: notes[0]!.id, verse: '1', text: '新曲 🎵' }] });
  assert.equal(changed.failed, undefined, changed.content);
  const second = (await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, changed.artifacts![0]!.id)).artifact;
  const third = await save({ expectedRevision: 0, label: 'Branch', edits: [pitchEdit('B')] });
  assert.equal(third.failed, undefined, third.content);
  const branch = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, third.artifacts![0]!.id);
  assert.deepEqual(second.version, { groupId: first, number: 2, derivedFromId: first });
  assert.deepEqual(branch.artifact.version, { groupId: first, number: 3, derivedFromId: first });
  assert.deepEqual((await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, first)).document, source.document);
  assert.deepEqual((await readScoreDraft(h.input.storageDirectory, h.input.sessionId, draft.summary.id)).document, human);
  assert.equal(inspectScoreDocument(branch.document).notes.find(note => note.id === 'melody')!.pitch!.step, 'B');
});

test('no-op editing returns the exact existing version and progress identity', async t => {
  const h = await setup(t), created = await h.save(), first = created.artifacts![0]!.id;
  const unchanged = await h.save({ revisionOf: first, expectedRevision: 0, edits: [{ type: 'set-articulation', noteId: 'melody', articulation: 'staccato', enabled: true }] });
  assert.equal(unchanged.failed, undefined, unchanged.content);
  assert.equal(JSON.parse(unchanged.content).unchanged, true);
  assert.deepEqual(unchanged.artifacts, created.artifacts); assert.equal(unchanged.progressKey, created.progressKey);
  assert.equal((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.length, 1);
});

test('notes and parts pages expose exact IDs and rational times; Unicode XML pages reassemble without splitting characters', async t => {
  const h = await setup(t), id = (await h.save()).artifacts![0]!.id;
  const source = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, id);
  const indexed = inspectScoreDocument(source.document);
  const notes = [];
  for (let offset = 0; offset < indexed.notes.length; offset += 2) {
    const result = await h.inspect(id, 'notes', { offset, limit: 2 }), page = JSON.parse(result.content);
    assert.equal(page.paginationUnit, 'items'); assert.equal(page.timing.unit, 'quarter-note-beats');
    notes.push(...page.notes);
  }
  assert.deepEqual(notes.map(({ offset: _offset, attackVelocity: _attack, releaseVelocity: _release, ...note }) => note), indexed.notes.map(note => ({
    ...note, ...(note.kind === 'rest' ? {muted:'unavailable',probability:'unavailable',velocityDeviation:'unavailable'} : {muted:false,probability:1,velocityDeviation:0}),
  })));
  assert.deepEqual(notes.map(n => [n.id,n.attackVelocity]), [['melody',75],['chord',null],['next',null],['bass',null],['rest','unavailable']]);
  assert.equal(notes.find(note => note.id === 'next').offset, '1/3');
  assert.equal(notes.find(note => note.kind === 'rest').measureIndex, 1);
  const part = JSON.parse((await h.inspect(id, 'parts', { limit: 1 })).content);
  assert.equal(part.parts[0].partId, indexed.parts[0]!.id); assert.equal(part.parts[0].measureCount, 2);
  let xml = '', offset = 0;
  while (true) {
    const page = JSON.parse((await h.inspect(id, 'xml', { offset, limit: 71 })).content);
    assert.equal(page.paginationUnit, 'unicode-code-points');
    assert.equal(page.xml.isWellFormed(), true); xml += page.xml;
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  assert.equal(xml, source.document.xml);
  const emojiOffset = Array.from(xml.slice(0, xml.indexOf('🎵'))).length;
  const emoji = JSON.parse((await h.inspect(id, 'xml', { offset: emojiOffset, limit: 1 })).content);
  assert.equal(emoji.xml, '🎵'); assert.equal(emoji.nextOffset, emojiOffset + 1);
  const end = JSON.parse((await h.inspect(id, 'notes', { offset: indexed.notes.length })).content);
  assert.deepEqual(end.notes, []); assert.equal(end.nextOffset, undefined);
  for (const [section, page] of [['notes', { offset: 999 }], ['xml', { offset: 1e6 }], ['parts', { limit: 257 }],
    ['notes', { offset: -1 }], ['notes', { limit: 0 }], ['xml', { limit: 16385 }], ['summary', { offset: 1 }], ['summary', { limit: 2 }]] as const) {
    assert.equal((await h.inspect(id, section, page)).invalidArguments, true);
  }
});

test('model MIDI control pages target the native project source and supply immutable edit identities', async t => {
  const h = await setup(t), sourceId = 'take';
  const bytes = midiBytes({ tracks: [
    [...midiText(0, 3, 'Conductor'), ...endTrack(480)],
    [...midiText(0, 3, 'Keys'), ...event(0, 0xcf, 40), ...event(0, 0xbf, 74, 65), ...event(0, 0xef, 0, 32), ...noteTrack({ channel: 16 })],
  ] });
  const { document } = await importMidiScore(bytes, { title: 'Take' });
  const source = await saveScoreArtifact(h.input.storageDirectory, h.input.sessionId, {
    document: projectFromLeaf(document, { currentSourceId: sourceId }), label: 'Project', source: { kind: 'editor' },
  });
  const inspect = (args = {}, id = source.id) => h.inspect(id, 'midi-controls', { sourceId, ...args });
  const first = await inspect();
  assert.ok(!first.failed, first.content);
  const page = JSON.parse(first.content) as ScoreMidiControlInspection & { documentRevision: number; sourceId: string };
  assert.equal(page.sourceId, sourceId);
  assert.equal(page.limit, 32);
  assert.deepEqual(page.tracks.map(track => [track.index, track.name, track.ticksPerQuarterNote]), [[1, 'Conductor', 480], [2, 'Keys', 480]]);
  const { groupId, trackId } = page;
  assert.equal(trackId, page.tracks[1]!.trackId);
  assert.deepEqual(page.events.map(e => e.control), [
    { kind: 'program-change', value: 40 }, { kind: 'cc', controller: 74, value: 65 }, { kind: 'pitch-bend', value: -4096 },
  ]);
  assert.equal((await inspect({ groupId, trackId })).progressKey, first.progressKey);
  const filtered = await inspect({ channel: 16, kind: 'cc', controller: 74 });
  assert.notEqual(filtered.progressKey, first.progressKey);
  const point = page.events[1]!;
  assert.deepEqual(JSON.parse(filtered.content).events, [{ eventId: point.eventId, tick: 0, channel: 16, port: 0, control: point.control }]);
  const conductor = await inspect({ groupId, trackId: page.tracks[0]!.trackId });
  assert.notEqual(conductor.progressKey, first.progressKey);
  assert.deepEqual(JSON.parse(conductor.content).events, []);
  for (const invalid of [
    { sourceId: undefined }, { sourceId: 'other' }, { sourceId: undefined, layoutId: 'desk' }, { pitchView: 'concert' },
    { trackId }, { groupId }, { channel: 0 }, { controller: 74 }, { kind: 'pitch-bend', controller: 74 }, { offset: 4 }, { limit: 65 },
  ]) assert.equal((await inspect(invalid)).invalidArguments, true, JSON.stringify(invalid));
  assert.equal((await h.inspect(source.id, 'notes', { channel: 16 })).invalidArguments, true);

  const revision = { revisionOf: source.id, expectedRevision: page.documentRevision, sourceId, edits: [
    { type: 'update-midi-control', groupId, trackId, eventId: point.eventId, tick: 240, channel: 16, control: { ...point.control, value: 12 } },
  ] };
  assert.equal((await h.save({ ...revision, sourceId: undefined })).invalidArguments, true);
  assert.equal((await h.save({ ...revision, expectedRevision: page.documentRevision + 1 })).invalidArguments, true);
  const revised = await h.save(revision);
  assert.ok(!revised.failed, revised.content);
  const after = JSON.parse((await inspect({ kind: 'cc' }, revised.artifacts![0]!.id)).content);
  assert.deepEqual(after.events, [{ ...point, tick: 240, control: { ...point.control, value: 12 } }]);
  const atTick = await inspect({ tick: 240 }, revised.artifacts![0]!.id);
  const otherTick = await inspect({ tick: 239 }, revised.artifacts![0]!.id);
  assert.notEqual(atTick.progressKey, otherTick.progressKey);
  assert.deepEqual(JSON.parse(atTick.content).events.filter((e: typeof point) => e.eventId === point.eventId), after.events);
  assert.deepEqual(JSON.parse(otherTick.content).events, []);
  assert.equal(after.documentRevision, page.documentRevision + 1);
  assert.deepEqual(JSON.parse((await inspect()).content).events, page.events);
});

test('large notation scores expose every part to the model without losing the selected control event', async t => {
  const h = await setup(t);
  const ids = Array.from({ length: 128 }, (_, i) => 'P' + (i + 1));
  const parts = ids.map(id => `<score-part id="${id}"><part-name>Orchestra desk ${id}</part-name></score-part>`);
  const bars = ids.map(id => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <note><rest/><duration>4</duration></note></measure></part>`);
  const created = await h.save({ label: 'Orchestra', xml: '<score-partwise><part-list>' + parts.join('') + '</part-list>' + bars.join('') + '</score-partwise>' });
  assert.ok(!created.failed, created.content);
  const original = created.artifacts![0]!.id;
  const collected: ScoreMidiControlInspection['tracks'] = [], pages = new Set<string>();
  let trackOffset: number | undefined = 0, revision = 0;
  do {
    const response = await h.inspect(original, 'midi-controls', trackOffset ? { trackOffset } : {});
    assert.ok(!response.failed, response.content);
    assert.ok([...response.content].length <= 16384);
    assert.ok(!pages.has(response.progressKey!));
    pages.add(response.progressKey!);
    const page = JSON.parse(response.content) as ScoreMidiControlInspection & { documentRevision: number; nextTrackOffset?: number };
    collected.push(...page.tracks);
    trackOffset = page.nextTrackOffset;
    if (trackOffset !== undefined) assert.equal(trackOffset, collected.length);
    revision = page.documentRevision;
  } while (trackOffset !== undefined);
  assert.deepEqual(collected.map(t => t.trackId), ids);
  const { groupId, trackId, channels } = collected.at(-1)!;
  const control = { kind: 'cc', controller: 11, value: 99 };
  const saved = await h.save({ revisionOf: original, expectedRevision: revision, edits: [
    { type: 'insert-midi-control', groupId, trackId, tick: 960, channel: channels[0], control },
  ] });
  assert.ok(!saved.failed, saved.content);
  const read = await h.inspect(saved.artifacts![0]!.id, 'midi-controls', { groupId, trackId, trackOffset: 127 });
  assert.ok(!read.failed, read.content);
  const result = JSON.parse(read.content);
  assert.equal(result.tracks[0].trackId, trackId);
  assert.deepEqual(result.events[0].control, control);
  assert.equal((await h.inspect(original, 'midi-controls', { trackOffset: 129 })).invalidArguments, true);
  assert.equal((await h.inspect(original, 'notes', { trackOffset: 1 })).invalidArguments, true);
});

test('control pagination resumes after the last complete event within the JSON budget', async t => {
  const h = await setup(t);
  const controls = Array.from({ length: 64 }, (_, n) => event(0, 0xb0, 11, n));
  const bytes = midiBytes({ tracks: [[...midiText(0, 3, '🎵'.repeat(128)), ...controls.flat(), ...noteTrack()]] });
  const { document } = await importMidiScore(bytes, { title: 'Expression' });
  for (const point of midiGroup(document).performance.tracks[0]!.events) {
    if (point.kind === 'channel' && point.status === 0xb0) point.id += 'a'.repeat(200);
  }
  const source = await saveScoreArtifact(h.input.storageDirectory, h.input.sessionId, { document, label: 'Expression', source: { kind: 'editor' } });
  const values: number[] = [];
  let offset: number | undefined = 0;
  do {
    const reply = await h.inspect(source.id, 'midi-controls', { layoutId: 'full-score', offset, limit: 64 });
    assert.ok(!reply.failed, reply.content);
    assert.ok([...reply.content].length <= 16384);
    const page = JSON.parse(reply.content) as ScoreMidiControlInspection & { nextOffset?: number };
    assert.equal(page.total, 64);
    assert.equal(page.tracks[0]!.name, '🎵'.repeat(48));
    assert.ok(page.events.length > 0 && page.events.length < 64);
    values.push(...page.events.map(point => point.control.value));
    offset = page.nextOffset;
    if (offset !== undefined) assert.equal(offset, values.length);
  } while (offset !== undefined);
  assert.deepEqual(values, controls.map((_, n) => n));
});

test('MIDI revisions preserve the complete backing and exact original bytes through the canonical editor', async t => {
  const h = await setup(t), bytes = midiBytes({ tracks: [noteTrack({ pitch: 60 })] });
  const { document } = await importMidiScore(bytes, { title: 'Performance' });
  const source = await saveScoreArtifact(h.input.storageDirectory, h.input.sessionId, { document, label: 'Performance', source: { kind: 'editor' }, original: { name: 'take.mid', mediaType: 'audio/midi', bytes } });
  const note = JSON.parse((await h.inspect(source.id, 'notes')).content).notes.find((note: { kind: string }) => note.kind === 'pitched');
  const edits = [{ type: 'set-pitch' as const, noteId: note.id as string, pitch: { step: 'G' as const, octave: 4 } }];
  const saved = await h.save({ revisionOf: source.id, expectedRevision: 0, edits });
  assert.equal(saved.failed, undefined, saved.content);
  const id = saved.artifacts![0]!.id, retained = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, id);
  assert.deepEqual(retained.document, (await (await createScoreEditor(document)).apply(edits, 0)).document);
  assert.equal(retained.document.version, 2); assert.equal(retained.document.groups[0]?.kind, 'midi'); assert.deepEqual(retained.artifact.original, source.original);
  assert.deepEqual((await readScoreArtifactOriginal(h.input.storageDirectory, h.input.sessionId, id))!.bytes, Buffer.from(bytes));
  const inspected = JSON.parse((await h.inspect(id)).content);
  assert.equal(inspected.midi, undefined); assert.deepEqual(inspected.original, source.original);
});

test('authoring a new version retains a large compressed MusicXML original with bounded reads', async t => {
  const h = await setup(t), name = 'source.mxl', mediaType = 'application/vnd.recordare.musicxml';
  const archive = {
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>'),
    'score.musicxml': strToU8(annotatedScore),
    'alternate.musicxml': strToU8(annotatedScore + '<!--' + 'x'.repeat(1024 * 1024) + '-->'),
  };
  const bytes = zipSync(archive, { level: 0 }), document = importScoreFile(bytes, name);
  const { storageDirectory, sessionId } = h.input;
  const source = await saveScoreArtifact(storageDirectory, sessionId, { document, label: 'Original', source: { kind: 'editor' },
    original: { name, mediaType, bytes } });
  const allocate = Buffer.allocUnsafe;
  const allocations = t.mock.method(Buffer, 'allocUnsafe', (size: number) => {
    assert.ok(size < bytes.length, 'Original verification must use bounded buffers');
    return allocate(size);
  });
  const saved = await h.save({ revisionOf: source.id, expectedRevision: document.revision, edits: [pitchEdit()] });
  assert.equal(saved.failed, undefined, saved.content);
  const id = saved.artifacts![0]!.id;
  const { artifact, document: revised } = await readScoreArtifact(storageDirectory, sessionId, id);
  assert.equal(artifact.version.derivedFromId, source.id);
  assert.deepEqual(artifact.original, source.original);
  assert.equal(inspectScoreDocument(revised).notes.find(note => note.id === 'melody')?.midiPitch, 67);
  await deleteStoredSessionArtifacts(storageDirectory, sessionId, { artifact: { kind: 'score', id: source.id }, scope: 'version' }, () => {});
  allocations.mock.restore();
  assert.deepEqual(await readScoreArtifactOriginal(storageDirectory, sessionId, id), { metadata: source.original, bytes: Buffer.from(bytes) });
});

test('foreign, deleted, archived and changed ownership reject reads or writes, and cancellation propagates', async t => {
  const h = await setup(t), id = (await h.save()).artifacts![0]!.id;
  const other = await createSession(h.input.storageDirectory, { title: 'Other', projectKey: 'set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const foreign = createScoreArtifactToolset({ ...h.input, sessionId: other.id });
  assert.equal((await foreign.callTool({ id: 'foreign', name: 'inspect_score_artifact', arguments: JSON.stringify({ artifactRef: id, section: 'summary' }) })).failed, true);
  await deleteStoredSessionArtifacts(h.input.storageDirectory, h.input.sessionId, { artifact: { kind: 'score', id }, scope: 'version' }, () => {});
  assert.equal((await h.save({ revisionOf: id, expectedRevision: 0, edits: [pitchEdit()] })).stop, true);
  await setSessionArchived(h.input.storageDirectory, h.input.sessionId, true);
  assert.equal((await h.save()).stop, true);
  await setSessionArchived(h.input.storageDirectory, h.input.sessionId, false);
  const wrongSet = createScoreArtifactToolset({ ...h.input, projectKey: 'different' });
  assert.equal((await wrongSet.callTool({ id: 'wrong', name: 'save_score_artifact', arguments: JSON.stringify({ label: 'Wrong', xml: annotatedScore }) })).stop, true);
  h.invalidate(); assert.equal((await h.save()).stop, true);
  h.controller.abort(); await assert.rejects(h.save(), { name: 'AbortError' });
  const deleted = await setup(t); await deleteSession(deleted.input.storageDirectory, deleted.input.sessionId);
  assert.equal((await deleted.save()).stop, true);
});

test('ownership is rechecked inside the final score metadata publication', async t => {
  const h = await setup(t);
  const interception = interceptStoredMutationSetup(t, key => key.includes('/versions/score_'), h.invalidate);
  const result = await h.save();
  interception.restore(); assert.ok(interception.fired()); assert.equal(result.stop, true);
  assert.deepEqual(await listStoredEntries(h.input.storageDirectory, 'live-smith-score-artifacts'), []);
});

test('cancellation during score metadata publication propagates and leaves no saved artifact', async t => {
  const h = await setup(t);
  const interception = interceptStoredMutationSetup(t, key => key.includes('/versions/score_'), () => h.controller.abort());
  await assert.rejects(h.save(), { name: 'AbortError' });
  interception.restore(); assert.ok(interception.fired());
  assert.deepEqual(await listStoredEntries(h.input.storageDirectory, 'live-smith-score-artifacts'), []);
});

test('unknown publication stops the actual model loop after one reserved write and remains inspectable', async t => {
  const h = await setup(t);
  let fired = false, calls = 0, result: Awaited<ReturnType<typeof h.save>> | undefined;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!fired && writes.some(write => write.key.includes('/versions/score_'))) { fired = true; throw new Error('lost commit acknowledgement'); }
  } });
  await runAgentLoop({ maxConsecutiveFailures: 2, externalTools: { names: ['save_score_artifact'], execute: async call => { calls++; result = await h.tools.callTool(call); return result; } },
    askModel: async () => ({ content: null, toolCalls: ['first', 'duplicate'].map(id => ({ id, name: 'save_score_artifact', arguments: JSON.stringify({ label: 'Theme', xml: annotatedScore }) })) }),
    observe: async () => '', confirmActions: async () => false, executeActions: async () => ({ results: [], mutationCount: 0 }) });
  restore(); assert.ok(fired); assert.equal(calls, 1); assert.ok(result);
  assert.equal(result.failed, true); assert.equal(result.stop, true); assert.equal(result.outcomeUnknown, true);
  const reservedId = JSON.parse(result.content).artifactRef;
  const records = await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId);
  assert.equal(records.artifacts.length, 1); assert.equal(records.artifacts[0]!.id, reservedId);
  const inspected = await h.inspect(reservedId); assert.equal(inspected.failed, undefined, inspected.content);
  assert.equal(JSON.parse(inspected.content).artifactRef, reservedId);
  assert.deepEqual(await listScoreDrafts(h.input.storageDirectory, h.input.sessionId), []);
});

test('the shared native runtime lists and executes score tools with the host-selected source and model actor', async t => {
  const h = await setup(t), live = deviceParameterFixture();
  const source = (await h.save()).artifacts![0]!.id;
  const runtime = await createSessionToolRuntime({ actor: h.input.actor, projectKey: h.input.projectKey, creativeBrief: '',
    algorithmRunner: { run: async () => assert.fail('Score tools must not run interactive algorithms') },
    plugins: { storageDirectory: h.input.storageDirectory, sessionId: h.input.sessionId, signal: h.input.signal },
    audio: { ...h.input, context: live.context, requestId: 'request', attachmentRefs: [], target: {},
      artifactSource: { kind: 'score', id: source }, onProgress() {}, onAssets() {} } });
  t.after(() => runtime.close());
  for (const definition of scoreArtifactTools) {
    const name = definition.function.name;
    assert.deepEqual(runtime.externalTools.tools().find(tool => tool.function.name === name), definition);
    assert.ok(runtime.tools(false).some(tool => tool.function.name === name));
  }
  const details = await runtime.externalTools.callTool({ id: 'expand', name: 'load_tool_details', arguments: JSON.stringify({ names: ['set-pitch'] }) });
  assert.ok(!details.failed);
  const save = runtime.tools(false).find(tool => tool.function.name === 'save_score_artifact')!;
  const schema = new Validator(save.function.parameters as Schema);
  assert.equal(schema.validate({ expectedRevision: 0, edits: [pitchEdit()] }).valid, true);
  assert.equal(schema.validate({ expectedRevision: 0, edits: [{ type: 'set-pitch' }] }).valid, false);
  const rejected = await runtime.externalTools.callTool({ id: 'replace', name: 'save_score_artifact', arguments: JSON.stringify({ label: 'Replace', xml: annotatedScore }) });
  assert.equal(rejected.invalidArguments, true);
  const saved = await runtime.externalTools.callTool({ id: 'save', name: 'save_score_artifact', arguments: JSON.stringify({ expectedRevision: 0, edits: [pitchEdit()] }) });
  assert.equal(saved.failed, undefined, saved.content);
  const read = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, saved.artifacts![0]!.id);
  assert.equal(read.artifact.version.derivedFromId, source); assert.deepEqual(read.artifact.source, h.input.actor);
  assert.deepEqual(live.writes, []); assert.equal(live.song.tempo, 120);
});

test('model chord text saves inspect the same structure and stable annotation IDs through immutable versions', async t => {
  const h = await setup(t), saved = await h.save(), id = saved.artifacts![0]!.id;
  const notes = JSON.parse((await h.inspect(id, 'notes')).content), note = notes.notes[0];
  const next = await h.save({ revisionOf: id, expectedRevision: notes.documentRevision, edits: [{ type: 'insert-annotation', annotation: {
    kind: 'harmony', position: { partId: note.partId, measureIndex: note.measureIndex, offset: '0', staff: note.staff }, placement: 'above', symbol: 'F#7(b9)/A#', relativeX: 4, relativeY: -8.5,
  } }] });
  assert.equal(next.failed, undefined, next.content);
  const ref = next.artifacts![0]!.id, page = JSON.parse((await h.inspect(ref, 'annotations')).content);
  const mark = page.annotations.find((a: { kind: string }) => a.kind === 'harmony');
  assert.equal(mark.chords[0].symbol, 'F#7(b9)/A#'); assert.equal(mark.chords[0].kind, 'dominant'); assert.deepEqual(mark.chords[0].bass, { step: 'A', alter: 1 });
  const changed = await h.save({ revisionOf: ref, expectedRevision: page.documentRevision, edits: [{ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, symbol: 'C11', relativeX: null } }] });
  assert.equal(changed.failed, undefined, changed.content);
  const result = JSON.parse((await h.inspect(changed.artifacts![0]!.id, 'annotations')).content).annotations.find((a: { id: string }) => a.id === mark.id);
  assert.deepEqual([mark.relativeX, mark.relativeY, result.relativeX, result.relativeY], [4, -8.5, undefined, -8.5]);
  assert.equal(result.chords[0].symbol, 'C11'); assert.deepEqual(result.chords[0].degrees, [{ value: 3, alter: 0, type: 'subtract', printObject: false }]);
  assert.equal(JSON.parse((await h.inspect(ref, 'annotations')).content).annotations.find((a: { id: string }) => a.id === mark.id).chords[0].symbol, 'F#7(b9)/A#');
  const bad = await h.save({ revisionOf: ref, expectedRevision: page.documentRevision, edits: [{ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, symbol: 'Cgarbage' } }] });
  assert.equal(bad.failed, true);
  assert.equal((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.length, 3);
});

test('model retyping a custom chord display writes the parsed meaning at the same annotation identity', async t => {
  const h = await setup(t);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><root><root-step>C</root-step></root><kind text="7">minor</kind></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>';
  const initial = (await h.save({ label: 'Chord meaning', xml })).artifacts![0]!.id;
  const page = JSON.parse((await h.inspect(initial, 'annotations')).content), mark = page.annotations.find((a: { kind: string }) => a.kind === 'harmony');
  assert.equal(mark.chords[0].symbol, 'C7'); assert.equal(mark.chords[0].kind, 'minor');
  const next = await h.save({ revisionOf: initial, expectedRevision: page.documentRevision, edits: [{ type: 'update-annotation', annotationId: mark.id, change: { kind: 'harmony', chordIndex: 0, symbol: 'C7' } }] });
  assert.equal(next.failed, undefined, next.content);
  const result = JSON.parse((await h.inspect(next.artifacts![0]!.id, 'annotations')).content).annotations.find((a: { id: string }) => a.id === mark.id);
  assert.equal(result.chords[0].kind, 'dominant'); assert.equal(result.chords[0].symbol, 'C7');
});

test('model annotation inspection supplies persistent IDs consumed by immutable revision saves',async t=>{
  const h=await setup(t),saved=await h.save(),id=saved.artifacts![0]!.id;
  const inspected=JSON.parse((await h.inspect(id,'annotations')).content),directions=JSON.parse((await h.inspect(id,'directions')).content);
  const lyric=inspected.annotations.find((value:{kind:string})=>value.kind==='lyric');assert.ok(lyric.id);assert.equal(directions.directions[0].sound.tempo,'92');
  const result=await h.save({revisionOf:id,expectedRevision:inspected.documentRevision,edits:[{type:'update-annotation',annotationId:lyric.id,change:{kind:'lyric',runs:[{index:0,text:'秋天'}]}},
    {type:'insert-annotation',annotation:{kind:'rehearsal',position:lyric.position,placement:'above',text:'副歌'}}]});
  assert.equal(result.failed,undefined,result.content);const next=result.artifacts![0]!.id;
  const read=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,next);assert.equal(read.document.revision,inspected.documentRevision+1);
  const revisionAnnotations=JSON.parse((await h.inspect(next,'annotations')).content).annotations;
  const mark=revisionAnnotations.find((value:{kind:string})=>value.kind==='rehearsal');
  assert.equal(mark.text,'副歌');
  const renamed=await h.save({revisionOf:next,expectedRevision:read.document.revision,edits:[{type:'update-annotation',annotationId:mark.id,change:{kind:'rehearsal',text:'副歌 B'}}]});
  assert.equal(renamed.failed,undefined,renamed.content);
  const later=JSON.parse((await h.inspect(renamed.artifacts![0]!.id,'annotations')).content).annotations;
  assert.equal(later.find((value:{id:string})=>value.id===mark.id).text,'副歌 B');
  const updated=revisionAnnotations.find((value:{id:string})=>value.id===lyric.id);assert.equal(updated.runs[0].text,'秋天');
  assert.equal(JSON.parse((await h.inspect(id,'annotations')).content).annotations.find((value:{id:string})=>value.id===lyric.id).runs[0].text,'été');
  const failed=await h.save({revisionOf:next,expectedRevision:read.document.revision,edits:[{type:'update-annotation',annotationId:lyric.id,change:{kind:'lyric',runs:[{index:0,text:'bad'}],actor:'injected'}}]});assert.equal(failed.failed,true);assert.equal((await listScoreArtifacts(h.input.storageDirectory,h.input.sessionId)).artifacts.length,3);
});

test('annotation pages retain complete item boundaries and explicitly omit oversized values with XML recovery',async t=>{
  const h=await setup(t),text='歌🎵'.repeat(3500),large='大'.repeat(18000);
  const xml=annotatedScore.replace('<words font-style="italic">let ring</words>',`<words id="one">${text}</words><words id="two">${text}</words><words id="large">${large}</words>`);
  const saved=await h.save({label:'Long lyrics',xml}),id=saved.artifacts![0]!.id;
  let offset=0;const entries:any[]=[];const pages:any[]=[];
  do{const page=JSON.parse((await h.inspect(id,'annotations',{offset,limit:256})).content);pages.push(page);entries.push(...page.annotations);if(page.nextOffset===undefined)break;assert.ok(page.nextOffset>offset);offset=page.nextOffset;}while(true);
  assert.equal(entries.find(value=>value.id==='one').text,text);assert.equal(entries.find(value=>value.id==='two').text,text);const omitted=entries.find(value=>value.contentOmitted);assert.ok(omitted);assert.equal(omitted.read.section,'xml');assert.ok(pages.length>1);
  let reconstructed='',xmlOffset=0;
  do{const page=JSON.parse((await h.inspect(id,'xml',{offset:xmlOffset,limit:16384})).content);reconstructed+=page.xml;if(page.nextOffset===undefined)break;xmlOffset=page.nextOffset;}while(true);
  assert.equal(reconstructed,(await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,id)).document.xml);assert.ok(reconstructed.includes(large));
  const concert = JSON.parse((await h.inspect(id, 'annotations', { offset: omitted.itemOffset, limit: 1, pitchView: 'concert' })).content);
  const reply = await h.call('inspect_score_artifact', concert.annotations[0].read);
  assert.equal(reply.failed, undefined, reply.content);
  const fallback = JSON.parse(reply.content);
  assert.equal(fallback.documentRevision, concert.documentRevision);
  assert.equal(fallback.pitchView, 'concert');
  assert.equal(fallback.xml, JSON.parse((await h.inspect(id, 'xml', { pitchView: 'concert', limit: 16384 })).content).xml);
});

test('model figured bass attaches to a recorded bass note and preserves the MIDI performance', async t => {
  const h = await setup(t), { storageDirectory, sessionId } = h.input;
  const bytes = midiBytes({ tracks: [[...event(0, 0xc2, 6), ...noteTrack({ channel: 3, pitch: 43, velocity: 73 })]] });
  const { document } = await importMidiScore(bytes, { title: 'Continuo' });
  const source = await saveScoreArtifact(storageDirectory, sessionId, { label: 'Continuo', document, source: { kind: 'editor' } });
  const page = JSON.parse((await h.inspect(source.id, 'notes')).content) as { documentRevision: number; notes: ScoreNote[] };
  const noteId = page.notes.find(note => note.midiPitch === 43)!.id;
  const figures = [{ number: '6' }, { prefix: 'sharp', number: '4' }];
  const insert = { type: 'insert-annotation', annotation: { kind: 'figured-bass', noteId, figures, parentheses: true, placement: 'below' } };
  const revision = { revisionOf: source.id, expectedRevision: page.documentRevision };
  const invalid = await h.save({ ...revision, edits: [insert, insert] });
  assert.equal(invalid.invalidArguments, true, invalid.content);
  assert.equal((await listScoreArtifacts(storageDirectory, sessionId)).artifacts.length, 1);

  const saved = await h.save({ ...revision, edits: [insert] });
  assert.equal(saved.failed, undefined, saved.content);
  const ref = saved.artifacts![0]!.id;
  const read = JSON.parse((await h.inspect(ref, 'annotations')).content) as { annotations: ScoreAnnotation[] };
  const mark = read.annotations.find(entry => entry.kind === 'figured-bass');
  assert.ok(mark);
  assert.deepEqual([mark.noteId, mark.figures, mark.parentheses, mark.placement], [noteId, figures, true, 'below']);
  const updated = await readScoreArtifact(storageDirectory, sessionId, ref);
  assert.deepEqual(await exportScoreMidi(updated.document), await exportScoreMidi(document));
});

test('model annotation revisions retain original file bytes and every source backing field',async t=>{
  const h=await setup(t),bytes=midiBytes({tracks:[noteTrack({pitch:60})]}),{document}=await importMidiScore(bytes,{title:'Original'});
  const source=await saveScoreArtifact(h.input.storageDirectory,h.input.sessionId,{document,label:'Original',source:{kind:'editor'},original:{name:'original.mid',mediaType:'audio/midi',bytes}});
  const saved=await h.save({revisionOf:source.id,expectedRevision:document.revision,edits:[{type:'insert-annotation',annotation:{kind:'words',position:{partId:midiGroup(document).parts[0]!.partId,measureIndex:0,offset:'1/3',staff:1,voice:null},placement:'above',text:'retain'}}]});
  assert.equal(saved.failed,undefined,saved.content);const id=saved.artifacts![0]!.id,read=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,id);
  assert.deepEqual(read.document.groups,document.groups);assert.deepEqual(read.artifact.original,source.original);assert.deepEqual((await readScoreArtifactOriginal(h.input.storageDirectory,h.input.sessionId,id))!.bytes,Buffer.from(bytes));
});


test('model reads the declared drum identity, authors its display position and preserves the imported original', async t => {
  const h = await setup(t);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Metal</part-name><score-instrument id="metal"><instrument-name>Sheet</instrument-name></score-instrument><midi-instrument id="metal"><midi-unpitched>117</midi-unpitched></midi-instrument></score-part></part-list><part id="P"><measure><note id="n" dynamics="91"><unpitched><display-step>B</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><instrument id="metal"/><notehead color="#336699">x</notehead><notations><articulations><accent/></articulations></notations></note></measure></part></score-partwise>';
  const bytes = Buffer.from(xml), document = importScoreFile(bytes,'Metal.musicxml');
  const {storageDirectory,sessionId} = h.input;
  const source = await saveScoreArtifact(storageDirectory,sessionId,{document,label:'Metal',source:{kind:'editor'},original:{name:'Metal.musicxml',mediaType:'application/xml',bytes}});
  const part = JSON.parse((await h.inspect(source.id,'parts')).content).parts[0];
  assert.deepEqual(part.percussion,[{id:'metal',name:'Sheet',key:116}]);
  const input = {kind:'unpitched',instrumentId:part.percussion[0].id,displayStep:'F',displayOctave:5,notehead:'diamond'};
  const changed = await h.save({revisionOf:source.id,expectedRevision:0,edits:[{type:'set-unpitched',noteId:'n',input}]});
  assert.equal(changed.failed,undefined,changed.content);
  const id = changed.artifacts![0]!.id;
  assert.deepEqual(JSON.parse((await h.inspect(id,'notes')).content).notes[0].percussion,input);
  const read = await readScoreArtifact(storageDirectory,sessionId,id);
  const note = parseMusicXml(read.document.xml).getElementById('n')!;
  assert.equal(note.getAttribute('dynamics'),'91');
  assert.equal(note.getElementsByTagName('notehead')[0]!.getAttribute('color'),'#336699');
  assert.equal(note.getElementsByTagName('accent').length,1);
  assert.deepEqual((await readScoreArtifactOriginal(storageDirectory,sessionId,id))!.bytes,bytes);
});

test('model range edits from a named layout resolve to the native part in each immutable version', async t => {
  const h = await setup(t), source = rangeBoundaryScore();
  const project = appendScoreSource(source,source), native = project.sources[1]!.id;
  const parts = scoreOwnerStructure(project).parts;
  project.layouts = [{id:'solo',name:'Desk',partIds:[parts[1]!.id]}];
  const first = await saveScoreArtifact(h.input.storageDirectory,h.input.sessionId,{document:project,label:'Desks',source:{kind:'editor'}});
  const read = async (id:string,section:string,scope:Record<string,string>) => {
    const reply = await h.inspect(id,section,scope);
    assert.equal(reply.failed,undefined,reply.content); return JSON.parse(reply.content);
  };
  const named = {layoutId:'solo',pitchView:'concert'}, page = await read(first.id,'parts',named);
  assert.equal(page.layoutId,'solo'); assert.equal(page.parts.length,1);
  const range = boundaryRange;
  const set = {type:'set-part-range',partId:page.parts[0].partId,range};
  const edit = await h.save({revisionOf:first.id,expectedRevision:page.documentRevision,pitchView:page.pitchView,edits:[set]});
  assert.equal(edit.failed,undefined,edit.content);
  const next = edit.artifacts![0]!.id;
  for (const scope of [named,{sourceId:native}] as Record<string,string>[]) {
    const current = await read(next,'parts',scope); assert.deepEqual(current.parts[0].range,range);
    for (const pitchView of ['written','concert']) {
      const notes:ScoreNote[] = (await read(next,'notes',{...scope,pitchView})).notes;
      assert.deepEqual(notes.filter(n => n.pitch).map(n => [n.midiPitch,n.rangeStatus]),[[58,'outside-playable'],[62,'within-range']]);
    }
  }
  assert.equal((await read(first.id,'parts',named)).parts[0].range,undefined);
  assert.equal((await read(next,'parts',{sourceId:project.sources[0]!.id})).parts[0].range,undefined);
  assert.equal((await h.inspect(next,'notes',{...named,sourceId:native})).invalidArguments,true);
});

test('model part inspection and edits share structure fields and revision admission', async t => {
  const h = await setup(t), saved = await h.save(), id = saved.artifacts![0]!.id;
  const before = JSON.parse((await h.inspect(id, 'parts')).content), part = before.parts[0];
  assert.equal(part.abbreviation, null); assert.equal(part.nameDisplay, false); assert.equal(part.abbreviationDisplay, false);
  const edited = await h.save({ revisionOf: id, expectedRevision: 0, edits: [
    { type: 'set-part-name', partId: part.partId, name: 'Solo' },
    { type: 'set-part-abbreviation', partId: part.partId, abbreviation: '' },
  ] });
  assert.equal(edited.failed, undefined, edited.content);
  const next = edited.artifacts![0]!.id, inspection = JSON.parse((await h.inspect(next, 'parts')).content);
  assert.equal(inspection.parts[0].name, 'Solo'); assert.equal(inspection.parts[0].abbreviation, '');
  const stale = await h.save({ revisionOf: next, expectedRevision: 0, edits: [{ type: 'set-part-name', partId: part.partId, name: 'Stale' }] });
  assert.equal(stale.failed, true);
});

test('model can add and delete score parts through the immutable revision tool', async t => {
  const h = await setup(t), saved = await h.save(), id = saved.artifacts![0]!.id;
  const before = JSON.parse((await h.inspect(id, 'parts')).content), referencePartId = before.parts[0].partId;
  const edited = await h.save({ revisionOf: id, expectedRevision: 0, edits: [
    { type: 'add-part', partId: 'Added', name: 'Added', presetId: 'bass-staff', referencePartId, referenceStaff: 1 },
    { type: 'insert-event', position: { partId: 'Added', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 3 } }] } },
  ] });
  assert.equal(edited.failed, undefined, edited.content);
  const addedId = edited.artifacts![0]!.id;
  const prior = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, addedId);
  const inspection = JSON.parse((await h.inspect(addedId, 'parts')).content);
  assert.equal(inspection.parts[1].partId, 'Added');
  const deleted = await h.save({ revisionOf: addedId, expectedRevision: prior.document.revision, edits: [{ type: 'delete-part', partId: referencePartId }] });
  assert.equal(deleted.failed, undefined, deleted.content);
  const deletedId = deleted.artifacts![0]!.id;
  const result = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, deletedId);
  const view = inspectScoreDocument(result.document);
  assert.deepEqual(view.parts.map(part => part.id), ['Added']);
  assert.ok(view.notes.some(note => note.partId === 'Added' && note.kind === 'pitched' && note.midiPitch === 48));
  assert.equal(result.document.revision, prior.document.revision + 1);
  assert.deepEqual(result.artifact.version, { groupId: id, number: 3, derivedFromId: addedId });
  assert.deepEqual((await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, addedId)).document, prior.document);
  const versions = await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId);
  const rejected = await h.save({ revisionOf: deletedId, expectedRevision: result.document.revision, edits: [{ type: 'delete-part', partId: 'Added' }] });
  assert.equal(rejected.failed, true);
  assert.deepEqual(await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId), versions);
  assert.deepEqual(await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, deletedId), result);
});

test('inspecting a project source supplies local editable note IDs and preserves both version originals', async t => {
  const h = await setup(t);
  const { createScoreWindowState } = await import('../../../src/app/score/window-state.js');
  const state = await createScoreWindowState({ storageDirectory: h.input.storageDirectory, sessionId: h.input.sessionId, projectKey: h.input.projectKey });
  t.after(() => state.close());
  const firstBytes = Buffer.from(annotatedScore), secondBytes = Buffer.from(annotatedScore.replace('Test composer', 'Second composer'));
  const first = await state.importFile('Song.musicxml', firstBytes);
  const project = await state.importFile('Song.musicxml', secondBytes, { draftId: first.draft.id, expectedRevision: 0 });
  const published = (await state.operate('publish', { draftId: project.draft.id, expectedRevision: 1 })).draft.published!;
  const a = JSON.parse((await h.inspect(published.id, 'sources', { limit: 1 })).content);
  const b = JSON.parse((await h.inspect(published.id, 'sources', { offset: a.nextOffset, limit: 1 })).content);
  const readNotes = async (artifact: string, sourceId: string) => JSON.parse((await h.inspect(artifact, 'notes', { sourceId })).content).notes;
  const [left, right] = [a.sources[0].id, b.sources[0].id];
  const notes = await readNotes(published.id, right);
  const note = notes.find((entry: { id: string }) => entry.id === 'melody');
  const result = await h.save({ revisionOf: published.id, sourceId: right, expectedRevision: 1, edits: [{ type: 'set-pitch', noteId: note.id, pitch: { step: 'F', octave: 4 } }] });
  assert.equal(result.failed, undefined, result.content);
  const id = result.artifacts![0]!.id;
  for (const [source, pitch] of [[left, 64], [right, 65]]) assert.equal((await readNotes(id, source)).find((entry: { id: string }) => entry.id === note.id).midiPitch, pitch);
  const overview = JSON.parse((await h.inspect(id, 'notes')).content);
  const visible = overview.notes.filter((entry: { tab?: { string: number } }) => entry.tab?.string === 2);
  const revised = await h.save({ revisionOf: id, expectedRevision: 2, edits: visible.map((entry: { id: string }) =>
    ({ type: 'set-pitch', noteId: entry.id, pitch: { step: 'G', octave: 4 } })) });
  assert.equal(revised.failed, undefined, revised.content);
  for (const source of [left, right]) assert.equal((await readNotes(revised.artifacts![0]!.id, source)).find((entry: { id: string }) => entry.id === note.id).midiPitch, 67);
  const { readScoreArtifactOriginal } = await import('../../../src/storage/score-artifacts.js');
  for (const [index, file] of project.draft.originals!.entries())
    assert.deepEqual((await readScoreArtifactOriginal(h.input.storageDirectory, h.input.sessionId, id, undefined, file.id))!.bytes, index ? secondBytes : firstBytes);
});

test('model tools crop a single occurrence in a new artifact revision and page the canonical source bounds', async t => {
  const h=await setup(t);
  const leaf=importScoreFile(new TextEncoder().encode(annotatedScore),'theme.musicxml');
  const source=leaf;
  const artifact=await saveScoreArtifact(h.input.storageDirectory,h.input.sessionId,{
    projectKey:h.input.projectKey,label:'Theme',source:h.input.actor,
    document:{format:'score-project',version:3,revision:0,title:'Theme',sources:[{id:'s',document:source}],occurrences:[{id:'take',sourceId:'s'}]},
  });
  const changed=await h.save({revisionOf:artifact.id,expectedRevision:0,edits:[{type:'set-occurrence-window',occurrenceId:'take',sourceStart:'2/2',sourceEnd:'7/2'}]});
  assert.equal(changed.failed,undefined,changed.content);
  const next=changed.artifacts![0]!.id;
  assert.deepEqual(JSON.parse((await h.inspect(next,'occurrences')).content).occurrences,[{id:'take',sourceId:'s',at:'0',sourceStart:'1',sourceEnd:'7/2'}]);
  assert.deepEqual(JSON.parse((await h.inspect(artifact.id,'occurrences')).content).occurrences,[{id:'take',sourceId:'s',at:'0'}]);
  const rejected=await h.save({revisionOf:next,expectedRevision:1,edits:[{type:'place-occurrence',sourceId:'s',at:'12',sourceStart:'1'}]});
  assert.equal(rejected.invalidArguments,true);
});

test('copying a project range requires a saved project and leaves its section marks in place', async t => {
  const h = await setup(t);
  const leaf = (await h.save({ label: 'Phrase', xml: twoNotePhrase })).artifacts![0]!.id;
  const section = { type: 'add-section', at: '0', text: 'Intro' };
  const copy = { type: 'copy-project-range', start: '0', end: '1', at: '4' };
  const mixed = await h.save({ revisionOf: leaf, expectedRevision: 0, edits: [section, copy] });
  assert.equal(mixed.invalidArguments, true);
  assert.deepEqual((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.map(a => a.id), [leaf]);

  const project = await h.save({ revisionOf: leaf, expectedRevision: 0, edits: [section] });
  assert.equal(project.failed, undefined, project.content);
  const revisionOf = project.artifacts![0]!.id;
  const before = JSON.parse((await h.inspect(revisionOf, 'sections')).content);
  const result = await h.save({ revisionOf, expectedRevision: before.documentRevision, edits: [copy] });
  assert.equal(result.failed, undefined, result.content);
  const saved = result.artifacts![0]!.id;
  assert.equal(JSON.parse((await h.inspect(saved, 'occurrences')).content).total, 2);
  assert.deepEqual(JSON.parse((await h.inspect(saved, 'sections')).content).sections, before.sections);
});

test('model range copies keep staggered source links and reject an overlapping revision atomically', async t => {
  const h = await setup(t), { storageDirectory, sessionId } = h.input;
  const document = appendScoreSource(importScoreDocument(clarinetScore), importScoreDocument(clarinetScore),
    { placement: { shift: 1, at: 2 } });
  const initial = await saveScoreArtifact(storageDirectory, sessionId, { label: 'Duet', document, source: h.input.actor });
  const copy = { type: 'copy-project-range', start: '1', end: '7/2', at: '8' };
  const result = await h.save({ revisionOf: initial.id, expectedRevision: 0, edits: [copy] });
  assert.equal(result.failed, undefined, result.content);
  const revisionOf = result.artifacts![0]!.id;
  const page = JSON.parse((await h.inspect(revisionOf, 'occurrences', { offset: 2 })).content);
  const [first, second] = page.occurrences;
  assert.deepEqual([first.laneId, first.sourceId, first.at, first.sourceEnd],
    [document.occurrences[0]!.id, document.sources[0]!.id, '8', '5/2']);
  assert.deepEqual([second.laneId, second.sourceId, second.at, second.sourceEnd],
    [document.occurrences[1]!.id, document.sources[1]!.id, '9', '3/2']);
  const input = { revisionOf, expectedRevision: page.documentRevision };
  const versions = await listScoreArtifacts(storageDirectory, sessionId);
  const rejected = await h.save({ ...input, edits: [{ type: 'move-occurrence', occurrenceId: first.id, at: '12' }, copy] });
  assert.equal(rejected.invalidArguments, true);
  assert.deepEqual(await listScoreArtifacts(storageDirectory, sessionId), versions);

  const revised = await h.save({ ...input, sourceId: first.sourceId, edits: [
    { type: 'set-note-velocity', noteId: 'clarinet', velocity: 83 },
  ] });
  assert.equal(revised.failed, undefined, revised.content);
  const attacks = async (id: string) => {
    const { notes } = JSON.parse((await h.inspect(id, 'notes')).content) as { notes: { at: string; attackVelocity: unknown }[] };
    return notes.filter(note => note.attackVelocity === 83).map(note => note.at);
  };
  assert.deepEqual(await attacks(revised.artifacts![0]!.id), ['1', '8']);
  assert.deepEqual(await attacks(revisionOf), []);
});

test('model authors section batches with stable identities in paged immutable project versions',async t=>{
  const h=await setup(t), first=(await h.save()).artifacts![0]!.id;
  const marked=await h.save({revisionOf:first,expectedRevision:0,edits:[{type:'add-section',at:'0',text:'Intro'},{type:'add-section',at:'3/2',text:'Verse'}]});
  assert.equal(marked.failed,undefined,marked.content);
  const second=marked.artifacts![0]!.id, a=JSON.parse((await h.inspect(second,'sections',{limit:1})).content);
  assert.deepEqual([a.total,a.nextOffset,a.sections[0].at,a.sections[0].text],[2,1,'0','Intro']);
  const b=JSON.parse((await h.inspect(second,'sections',{offset:1})).content).sections[0];
  const changed=await h.save({revisionOf:second,expectedRevision:1,edits:[{type:'remove-section',sectionId:a.sections[0].id},{type:'update-section',sectionId:b.id,at:'1',text:'Theme'}]});
  assert.deepEqual(JSON.parse((await h.inspect(changed.artifacts![0]!.id,'sections')).content).sections,[{id:b.id,at:'1',text:'Theme'}]);
  assert.deepEqual(JSON.parse((await h.inspect(first,'sections')).content).sections,[]);
});

test('model tool tuplets are independently paged and remain addressable through fill and ratio edits', async t => {
  const h=await setup(t);
  const source=createScoreDocument({title:'Ratio',parts:[{id:'P',name:'Staff',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const artifact=await h.save({label:'Ratio',xml:source.xml});
  const first=artifact.artifacts![0]!.id;
  const position={partId:'P',measureIndex:0,offset:'0',voice:'1',staff:1}, unit={value:'eighth',dots:0};
  const created=await h.save({revisionOf:first,expectedRevision:0,edits:[{type:'create-tuplet',position,actual:3,normal:2,unit}]});
  assert.equal(created.failed,undefined,created.content);
  const edition=created.artifacts![0]!.id;
  const [group]=JSON.parse((await h.inspect(edition,'tuplets')).content).tuplets;
  assert.deepEqual([group.actual,group.normal,group.noteIds.length],[3,2,3]);
  const changed=await h.save({revisionOf:edition,expectedRevision:1,edits:[
    {type:'insert-event',position,duration:unit,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}},
    {type:'edit-tuplet',tupletId:group.id,change:{kind:'ratio',actual:5,normal:4}},
  ]});
  assert.equal(changed.failed,undefined,changed.content);
  const changedId=changed.artifacts![0]!.id;
  const [updated]=JSON.parse((await h.inspect(changedId,'tuplets')).content).tuplets;
  assert.deepEqual([updated.id,updated.actual,updated.normal,updated.noteIds.length],[group.id,5,4,5]);
  const pitched=JSON.parse((await h.inspect(changedId,'notes')).content).notes.find((note:{kind:string})=>note.kind==='pitched');
  assert.deepEqual([pitched.at,pitched.duration],['0','2/5']);
});

test('model declaration pages return exact editable identities and preserve prior artifact versions', async t => {
  const h = await setup(t);
  const score = createScoreDocument({title:'Keys',parts:[{id:'P',name:'Keys',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const original = (await h.save({label:'Keys',xml:score.xml})).artifacts![0]!.id;
  const page = JSON.parse((await h.inspect(original,'declarations',{limit:1})).content);
  assert.equal(page.total,3); assert.equal(page.nextOffset,1);
  const id = page.declarations[0].id;
  const result = await h.save({revisionOf:original,expectedRevision:0,edits:[
    {type:'move-declaration',declarationId:id,position:{partId:'P',staff:null,measureIndex:0,offset:'2/3'}},
    {type:'set-key-signature',partId:'P',staff:null,measureIndex:0,offset:'2/3',declarationId:id,fifths:2,mode:'minor'},
  ]});
  assert.equal(result.failed,undefined,result.content);
  const current = JSON.parse((await h.inspect(result.artifacts![0]!.id,'declarations',{offset:2})).content);
  assert.deepEqual(current.declarations,[{id,kind:'key-signature',partId:'P',measureIndex:0,staff:null,offset:'2/3',value:{fifths:2,mode:'minor'}}]);
  assert.deepEqual(JSON.parse((await h.inspect(original,'declarations',{limit:1})).content).declarations,page.declarations);
});

test('model-authored insert mode shifts the saved score through the same revision command',async t=>{
  const h=await setup(t);
  const xml='<score-partwise><part-list><score-part id="P"><part-name>Lead</part-name></score-part></part-list><part id="P"><measure number="1"><note id="lead"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>';
  const saved=await h.save({label:'Lead',xml});
  const revised=await h.save({revisionOf:saved.artifacts![0]!.id,expectedRevision:0,edits:[{type:'insert-event',position:{partId:'P',measureIndex:0,offset:'0',voice:'1',staff:1},insertion:{scope:'voice'},duration:{value:'quarter',dots:0},content:{kind:'rest'}}]});
  assert.equal(revised.failed,undefined,revised.content);
  const artifact=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,revised.artifacts![0]!.id);
  assert.equal(inspectScoreDocument(artifact.document).notes.find(note=>note.id==='lead')!.at,'1');
});

test('model and MCP layout reads carry saved boundaries through a page edit and visibility restore', async t=>{
  const h = await setup(t);
  const score = createScoreDocument({ title: 'Desk', parts: [{ id: 'P1', name: 'Flute', presetId: 'treble-staff' }],
    measures: 6, meter: { beats: 4, beatType: 4 } });
  const xml = score.xml.replace('</attributes>', '</attributes><direction><direction-type><words id="cue">Quietly</words></direction-type></direction>');
  const first = (await h.save({ label: 'Desk', xml })).artifacts![0]!.id;
  const layout = { id: 'solo', name: 'Solo', partIds: ['P1'], hiddenWords: [{ annotationId: 'cue' }],
    breaks: [{ kind: 'page', partId: 'P1', measureIndex: 2 }],
    multiMeasureRests: { splitBefore: [{ partId: 'P1', measureIndex: 2 }] } };
  const revised = await h.save({ revisionOf: first, expectedRevision: 0, edits: [{ type: 'set-layout', layout }] });
  assert.equal(revised.failed, undefined, revised.content);
  const second = revised.artifacts![0]!.id;
  const firstRead = JSON.parse((await h.inspect(second, 'layouts')).content).layouts[0];
  assert.deepEqual(firstRead.layout.breaks, [{ kind: 'page', target: { kind: 'native', partId: 'P1', at: '8' } }]);
  assert.deepEqual(firstRead.layout.multiMeasureRests, { splitBefore: [{ target: { kind: 'native', partId: 'P1', at: '8' } }] });
  assert.deepEqual(firstRead.positions.breaks.map((position: { measureIndex: number }) => position.measureIndex), [2]);
  assert.deepEqual(JSON.parse((await h.inspect(first, 'layouts')).content).layouts, []);

  const settings = { ...DEFAULT_SCORE_PAGE, paper: 'letter', staffSize: 6 };
  const pageOverrides = [{ pageNumber: 2, paper: 'legal', orientation: 'landscape', margins: { left: 14, top: 6, right: 8, bottom: 10 } }];
  const batch = [{ ...firstRead.layout, page: settings, frontMatter: { blankPages: 1 }, pageOverrides },
    { id: 'full-score', name: 'Full score', page: settings, frontMatter: { cover: true, blankPages: 2 } }];
  const paged = await h.save({ revisionOf: second, expectedRevision: 1, edits: batch.map(layout => ({ type: 'set-layout', layout })) });
  assert.equal(paged.failed, undefined, paged.content);
  const version = paged.artifacts![0]!.id;
  const pagedRead = JSON.parse((await h.inspect(version, 'layouts')).content).layouts;
  assert.deepEqual(pagedRead.map((item: { layout: unknown }) => item.layout), batch);
  assert.deepEqual(pagedRead[0].positions, firstRead.positions);
  assert.deepEqual(JSON.parse((await h.inspect(second, 'layouts')).content).layouts, [firstRead]);

  const external = createScoreArtifactToolset({ ...h.input, actor: { kind: 'mcp', clientId: 'editor', clientName: 'Music editor' } });
  const externalRead = await external.callTool({ id: 'read', name: 'inspect_score_artifact',
    arguments: JSON.stringify({ artifactRef: version, section: 'layouts' }) });
  assert.deepEqual(JSON.parse(externalRead.content).layouts, pagedRead);
  const { hiddenWords: _hidden, ...visible } = pagedRead[0].layout;
  const restored = await external.callTool({ id: 'restore', name: 'save_score_artifact',
    arguments: JSON.stringify({ revisionOf: version, expectedRevision: 2, edits: [{ type: 'set-layout', layout: visible }] }) });
  assert.equal(restored.failed, undefined, restored.content);
  const latest = await h.inspect(restored.artifacts![0]!.id, 'layouts');
  assert.deepEqual(JSON.parse(latest.content).layouts[0], { layout: visible, positions: firstRead.positions });
});

test('model XML pages return the portable score for the requested layout', async t => {
  const h = await setup(t), initial = createScoreDocument({ title: 'Duo', parts: [{ id: 'lead', name: 'Flute', presetId: 'treble-staff' }, { id: 'low', name: 'Bass', presetId: 'bass-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const first = (await h.save({ label: 'Duo', xml: initial.xml })).artifacts![0]!.id;
  const version = (await h.save({ revisionOf: first, expectedRevision: 0, edits: [{ type: 'set-layout', layout: { id: 'solo', name: 'Solo', partIds: ['lead'] } }] })).artifacts![0]!.id;
  const { importPortableScore } = await import('../../../src/score/project.js');
  let offset: number | undefined = 0, xml = '';
  do {
    const page = await h.inspect(version, 'xml', { layoutId: 'solo', limit: 127, offset });
    assert.equal(page.failed, undefined, page.content); const data = JSON.parse(page.content); xml += data.xml; offset = data.nextOffset;
  } while (offset !== undefined);
  const restored = importPortableScore(importScoreDocument(xml)); assert.ok(restored.version !== 3);
  assert.deepEqual(inspectScoreDocument(restored).parts.map(part => part.id), ['lead']); assert.equal(restored.layouts?.[0]?.id, 'solo');
  assert.equal((await h.inspect(version, 'xml', { layoutId: 'missing' })).invalidArguments, true);
  assert.equal((await h.inspect(version, 'xml', { layoutId: 'solo', sourceId: 'source' })).invalidArguments, true);
});

test('model revisions reject replacing a native part in one batch before publishing a new immutable artifact', async t => {
  const h = await setup(t), saved = await h.save(), id = saved.artifacts![0]!.id;
  const source = await readOwnerArtifact(h.input.storageDirectory, h.input.sessionId, id);
  const part = inspectScoreDocument(source.document.version === 3 ? source.document.sources[0]!.document : source.document).parts[0]!.id;
  const add = (partId: string, referencePartId: string) => ({type: 'add-part', partId, name: partId, presetId: 'treble-staff', referencePartId, referenceStaff: 1 });
  const result = await h.save({revisionOf: id, expectedRevision: source.document.revision, edits: [
    add('spare', part), {type: 'delete-part', partId: part}, add(part, 'spare'),
  ]});
  assert.equal(result.invalidArguments, true);
  assert.match(result.content, /part ID/i);
  assert.deepEqual((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.map(artifact => artifact.id), [id]);
  assert.deepEqual((await readOwnerArtifact(h.input.storageDirectory, h.input.sessionId, id)).document, source.document);
});

test('the model revises a selected phrase into a new immutable score version with its original at the same reference', async t => {
  const h = await setup(t), saved = await h.save({label:'Phrase',xml:twoNotePhrase}), id = saved.artifacts![0]!.id;
  const first = JSON.parse((await h.inspect(id,'notes')).content);
  const changed = await h.save({revisionOf:id,expectedRevision:first.documentRevision,edits:[{type:'retrograde-events',noteIds:['last','first']}]});
  assert.equal(changed.failed,undefined,changed.content);
  const notes = async (ref: string) => JSON.parse((await h.inspect(ref,'notes')).content).notes as ScoreNote[];
  assert.equal((await notes(changed.artifacts![0]!.id)).find(n=>n.id==='first')!.at,'1');
  assert.equal((await notes(id)).find(n=>n.id==='first')!.at,'0');
});


test('model save and inspect round-trip authored staff lines and independent display octaves by exact declaration identity',async t=>{
  const h=await setup(t);
  const xml='<score-partwise><part-list><score-part id="P"><part-name>Two staves</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions><staves>2</staves><clef number="1" id="upper"><sign>G</sign><line>2</line></clef><clef number="2" id="lower"><sign>C</sign><line>5</line><clef-octave-change>-1</clef-octave-change></clef></attributes><note id="n"><pitch><step>C</step><octave>3</octave></pitch><duration>8</duration><type>whole</type><staff>2</staff></note></measure></part></score-partwise>';
  let ref=(await h.save({label:'Clefs',xml})).artifacts![0]!.id;
  for (const [clef,octaveChange] of [['G3',2],['F2',undefined],['C1',0]] as const) {
    const inspected=JSON.parse((await h.inspect(ref,'declarations')).content);
    const lower=inspected.declarations.find((d:{id:string})=>d.id==='lower');
    assert.ok(lower.value);
    const edit={type:'set-clef',partId:lower.partId,staff:lower.staff,measureIndex:lower.measureIndex,offset:lower.offset,declarationId:lower.id,clef,...(octaveChange===undefined?{}:{octaveChange})};
    const changed=await h.save({revisionOf:ref,expectedRevision:inspected.documentRevision,pitchView:inspected.pitchView,edits:[edit]});
    assert.equal(changed.failed,undefined,changed.content);ref=changed.artifacts![0]!.id;
    const page=JSON.parse((await h.inspect(ref,'declarations')).content);
    assert.deepEqual(page.declarations.find((d:{id:string})=>d.id==='lower').value,{clef,octaveChange:octaveChange??2});
    assert.deepEqual(page.declarations.find((d:{id:string})=>d.id==='upper').value,{clef:'treble',octaveChange:0});
  }
  const saved=await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,ref);
  assert.equal(inspectScoreDocument(saved.document).notes.find(n=>n.id==='n')?.midiPitch,48);
});

test('model and MCP harmony saves preserve structural display ownership and explicit text replacement through admission', async t => {
  const h = await setup(t);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><root><root-step>F</root-step><root-alter location="left">1</root-alter></root><kind text="7" use-symbols="no">dominant</kind><bass><bass-step>A</bass-step><bass-alter location="left">1</bass-alter></bass></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>';
  const initial = (await h.save({ label: 'Spelling', xml })).artifacts![0]!.id;
  const pitch = { root: { step: 'D', alter: 1 }, bass: { step: 'B', alter: -1 } };
  const patch = (fields: object) => ({ type: 'update-annotation', annotationId: 'h', change: { kind: 'harmony', chordIndex: 0, ...fields } });
  const grouped = await h.save({ revisionOf: initial, expectedRevision: 0, edits: [patch({ ...pitch, kindText: 'dom7' })] });
  assert.equal(grouped.failed, undefined, grouped.content);
  const tools = createScoreArtifactToolset({ ...h.input, actor: { kind: 'mcp', clientId: 'spelling-editor', clientName: 'Score editor' } });
  const split = await tools.callTool({ id: 'structure', name: 'save_score_artifact', arguments: JSON.stringify({ revisionOf: initial, expectedRevision: 0, edits: [patch(pitch), patch({ kindText: 'dom7' })] }) });
  assert.equal(split.failed, undefined, split.content);
  const saved = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, split.artifacts![0]!.id);
  assert.equal(saved.document.xml, (await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, grouped.artifacts![0]!.id)).document.xml);
  const mark = JSON.parse((await h.inspect(split.artifacts![0]!.id, 'annotations')).content).annotations.find((value: { id: string }) => value.id === 'h');
  assert.equal(mark.chords[0].symbol, '#Ddom7/bB');
  const text = await tools.callTool({ id: 'text', name: 'save_score_artifact', arguments: JSON.stringify({ revisionOf: split.artifacts![0]!.id, expectedRevision: 1, edits: [patch({ symbol: 'D#7/Bb' })] }) });
  assert.equal(text.failed, undefined, text.content);
  const printed = JSON.parse((await h.inspect(text.artifacts![0]!.id, 'annotations')).content).annotations.find((value: { id: string }) => value.id === 'h');
  assert.equal(printed.chords[0].symbol, 'D#7/Bb');
});

for(const format of ['musicxml','mxl'] as const)test('model review resolution retains exact '+format+' original bytes',async t=>{
  const h=await setup(t),{storageDirectory,sessionId}=h.input;
  const bytes=format==='mxl'?Buffer.from(zipSync({'META-INF/container.xml':strToU8('<container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>'),'score.musicxml':strToU8(annotatedScore)})):Buffer.from(annotatedScore);
  const original={name:'Review.'+format,mediaType:format==='mxl'?'application/vnd.recordare.musicxml':'application/vnd.recordare.musicxml+xml',bytes};
  const first=await saveScoreArtifact(storageDirectory,sessionId,{document:importScoreFile(bytes,original.name),label:'Review',source:{kind:'editor'},original});
  const marked=await h.save({revisionOf:first.id,expectedRevision:0,edits:[{type:'add-review-comment',text:'Entry',target:[{kind:'note',noteId:'chord'}]}]});
  const commentId=JSON.parse(marked.content).createdCommentIds[0],markedId=marked.artifacts![0]!.id;
  const changed=await h.save({revisionOf:markedId,expectedRevision:1,edits:[{type:'update-review-comment',commentId,resolution:'resolved'}]});
  assert.equal(changed.failed,undefined,changed.content);const changedId=changed.artifacts![0]!.id;
  assert.deepEqual(await readScoreArtifactOriginal(storageDirectory,sessionId,changedId),{metadata:first.original,bytes});
  assert.equal((await readScoreArtifact(storageDirectory,sessionId,markedId)).document.reviewComments?.[0]?.resolution,undefined);
  assert.equal((await readScoreArtifact(storageDirectory,sessionId,changedId)).document.reviewComments?.[0]?.resolution,'resolved');
});

test('model and MCP share harmony frame fields, printed state and exact revision admission', async t => {
  const h = await setup(t), created = await h.save(), original = created.artifacts![0]!.id;
  const frame = { strings: 4, frets: 3, notes: [{string: 3, fret: 1, barre: 'start'}, {string: 1, fret: 1, barre: 'stop'}] };
  const position = { partId: 'P1', measureIndex: 0, offset: '0', staff: 1 };
  const inserted = await h.save({revisionOf:original,expectedRevision:0,edits:[{type:'insert-annotation',annotation:{kind:'harmony',placement:'above',position,symbol:'C',frame}}]});
  assert.equal(inserted.failed, undefined, inserted.content);
  const ref = inserted.artifacts![0]!.id, tools = createScoreArtifactToolset({...h.input,actor:{kind:'mcp',clientId:'tab',clientName:'Tab editor'}});
  const result = await tools.callTool({id:'read',name:'inspect_score_artifact',arguments:JSON.stringify({artifactRef:ref,section:'annotations'})});
  const read = JSON.parse(result.content), mark = read.annotations.find((a: {frame?: unknown})=>a.frame);
  assert.deepEqual(mark.frame, frame);
  const patch = (expectedRevision: number) => tools.callTool({id:'write',name:'save_score_artifact',arguments:JSON.stringify({revisionOf:ref, expectedRevision,
    edits:[{type:'update-annotation',annotationId:mark.id,change:{kind:'harmony',chordIndex:0,printFrame:false}}]})});
  assert.equal((await patch(read.documentRevision - 1)).failed, true);
  const saved = await patch(read.documentRevision); assert.equal(saved.failed, undefined, saved.content);
  const view = JSON.parse((await h.inspect(saved.artifacts![0]!.id,'annotations')).content).annotations.find((a:{id:string})=>a.id===mark.id);
  assert.deepEqual(view.frame, frame); assert.equal(view.printFrame, false);
});

test('the model creates a Roman numeral and MCP reads and edits the same numeric degree and spelling', async t => {
  const h = await setup(t), original = (await h.save()).artifacts![0]!.id;
  const inserted = await h.save({revisionOf:original,expectedRevision:0,edits:[{type:'insert-annotation',annotation:{
    kind:'harmony',placement:'above',position:{partId:'P1',measureIndex:0,offset:'1',staff:1},
    numeral:{value:5,key:{fifths:0,mode:'major'}},kindValue:'major',inversion:1,bass:null,degrees:[]
  }}]});
  assert.equal(inserted.failed,undefined,inserted.content);
  const ref=inserted.artifacts![0]!.id, page=JSON.parse((await h.inspect(ref,'annotations')).content);
  const mark=page.annotations.find((item:{kind:string;chords?:{numeral:string}[]})=>item.chords?.[0]?.numeral==='5');
  assert.equal(mark.chords[0].symbol,'V6');assert.equal(mark.chords[0].inversion,1);
  const mcp=createScoreArtifactToolset({...h.input,actor:{kind:'mcp',clientId:'analysis',clientName:'Harmony'}});
  const response=await mcp.callTool({id:'write',name:'save_score_artifact',arguments:JSON.stringify({revisionOf:ref,expectedRevision:page.documentRevision,
    edits:[{type:'update-annotation',annotationId:mark.id,change:{kind:'harmony',chordIndex:0,numeral:{text:'5'},inversionText:'⁶'}}]})});
  assert.equal(response.failed,undefined,response.content);
  const view=JSON.parse((await h.inspect(response.artifacts![0]!.id,'annotations')).content).annotations.find((item:{id:string})=>item.id===mark.id);
  assert.deepEqual([view.chords[0].numeral,view.chords[0].numeralText,view.chords[0].inversionText,view.chords[0].symbol],['5','5','⁶','5⁶']);
});

test('model staff inspection locates a local instrument change from a named project view', async t => {
  const h = await setup(t);
  const leaf = importScoreDocument(twoNotePhrase);
  const project = appendScoreSource(leaf, leaf);
  const [part, sibling] = scoreOwnerStructure(project).parts;
  const layoutId = 'solo';
  project.layouts = [{ id: layoutId, name: 'Solo', partIds: [part!.id] }];
  const original = await saveScoreArtifact(h.input.storageDirectory, h.input.sessionId, { label: 'Duo', document: project, source: { kind: 'editor' } });
  const position = { partId: part!.id, measureIndex: 0, staff: 1, offset: '1/2' };
  const inspect = async (id: string, query: Record<string, unknown> = { position, layoutId }) => {
    const page = await h.inspect(id, 'staff-role', query);
    assert.equal(page.failed, undefined, page.content);
    return (JSON.parse(page.content) as { staffRole: ScoreStaffRoleInspection }).staffRole;
  };
  const initial = await inspect(original.id);
  const { sourceId, position: native } = initial.source;
  const change = { presetId: 'bass-clarinet-bb', label: 'B. Cl.' };
  const edit = { type: 'set-instrument-change', position: native, ...change };
  const revision = { revisionOf: original.id, expectedRevision: initial.documentRevision };
  assert.equal((await h.save({ ...revision, layoutId, edits: [{ ...edit, position }] })).failed, true);
  const saved = await h.save({ ...revision, sourceId, edits: [edit] });
  assert.equal(saved.failed, undefined, saved.content);
  const ref = saved.artifacts![0]!.id;
  const labels = await h.inspect(ref, 'annotations', { layoutId });
  assert.equal(labels.failed, undefined, labels.content);
  const mark = (JSON.parse(labels.content) as { annotations: ScoreAnnotation[] }).annotations.find(entry => entry.kind === 'words');
  assert.ok(mark?.kind === 'words');
  assert.deepEqual([mark.text, mark.editableFields], [change.label, []]);
  const { partId, measureIndex, offset, staff } = mark.position;
  const visible = await inspect(ref, { layoutId, position: { partId, measureIndex, offset, staff } });
  assert.deepEqual(visible.instrumentChange, change);
  const rename = await h.save({ revisionOf: ref, expectedRevision: visible.documentRevision, layoutId,
    edits: [{ type: 'update-annotation', annotationId: mark.id, change: { kind: 'words', text: 'Solo' } }] });
  assert.equal(rename.failed, true);
  const written = await h.inspect(ref, 'notes', { layoutId, pitchView: 'written' });
  assert.equal(written.failed, undefined, written.content);
  const notes = (JSON.parse(written.content) as { notes: ScoreNote[] }).notes;
  assert.deepEqual(notes.filter(note => note.kind === 'pitched').map(note => [note.pitch, note.midiPitch]),
    [[{ step: 'C', octave: 4 }, 60], [{ step: 'E', octave: 5 }, 62]]);
  assert.deepEqual((await inspect(ref, { sourceId, position: native })).instrumentChange, change);
  assert.equal((await inspect(ref, { position: { ...position, partId: sibling!.id } })).instrumentChange, undefined);
  assert.equal((await inspect(ref, { position: { ...position, offset: '1' } })).instrumentChange, undefined);
  assert.equal((await inspect(original.id)).instrumentChange, undefined);
  const cleared = await h.save({ revisionOf: ref, expectedRevision: visible.documentRevision, sourceId,
    edits: [{ type: 'set-instrument-change', position: visible.source.position, presetId: null }] });
  assert.equal(cleared.failed, undefined, cleared.content);
  assert.equal((await inspect(cleared.artifacts![0]!.id)).instrumentChange, undefined);
});

test('model and MCP staff edits publish new source-scoped versions while preserving the original notation file', async t => {
  const h = await setup(t);
  const read = (id: string) => readOwnerArtifact(h.input.storageDirectory, h.input.sessionId, id);
  const {createScoreWindowState} = await import('../../../src/app/score/window-state.js');
  const state = await createScoreWindowState(h.input);
  t.after(() => state.close());
  const first = await state.importFile('first.musicxml', Buffer.from(twoNotePhrase));
  const second = await state.importFile('second.musicxml', Buffer.from(twoNotePhrase), {draftId:first.draft.id,expectedRevision:first.draft.revision});
  const published = await state.operate('publish', {draftId:second.draft.id,expectedRevision:second.draft.revision});
  const {artifact:original,document:project} = await read(published.draft.published!.id);
  assert.ok(project.version === 3);
  const [other, target] = project.sources;
  const partId = inspectScoreDocument(target!.document).parts[0]!.id;
  const add = {type:'add-staff',partId,referenceStaff:1,side:'above'};
  const rejected = await h.save({revisionOf:original.id,expectedRevision:project.revision,edits:[add]});
  assert.equal(rejected.failed, true);
  const result = await h.save({revisionOf:original.id,expectedRevision:project.revision,sourceId:target!.id,edits:[add]});
  assert.equal(result.failed, undefined, result.content);
  const added = await read(result.artifacts![0]!.id);
  assert.ok(added.document.version === 3);
  assert.deepEqual(added.document.sources.find(source => source.id === other!.id), other);
  const heads = (document: NonNullable<typeof target>['document']) => inspectScoreDocument(document).notes.filter(note => note.kind !== 'rest');
  const targetView = added.document.sources.find(source => source.id === target!.id)!.document;
  assert.deepEqual(heads(targetView).map(note => [note.id,note.staff]), heads(target!.document).map(note => [note.id,2]));

  const mcp = createScoreArtifactToolset({...h.input,actor:{kind:'mcp',clientId:'staff-editor',clientName:'Staff Editor'}});
  const response = await mcp.callTool({id:'staff-delete',name:'save_score_artifact',arguments:JSON.stringify({
    revisionOf:added.artifact.id, expectedRevision:added.document.revision, sourceId:target!.id,
    edits:[{type:'delete-staff',partId,staff:2}],
  })});
  assert.equal(response.failed, undefined, response.content);
  const deleted = await read(response.artifacts![0]!.id);
  assert.ok(deleted.document.version === 3);
  assert.deepEqual(heads(deleted.document.sources.find(source => source.id === target!.id)!.document), []);
  assert.deepEqual(deleted.document.sources.find(source => source.id === other!.id), other);
  assert.deepEqual((await read(original.id)).document, project);
  assert.deepEqual((await read(added.artifact.id)).document, added.document);
  for (const artifact of [original, added.artifact, deleted.artifact]) {
    for (const file of second.draft.originals!)
      assert.deepEqual((await readScoreArtifactOriginal(h.input.storageDirectory, h.input.sessionId, artifact.id, undefined, file.id))!.bytes, Buffer.from(twoNotePhrase));
  }
});

test('model and MCP tools author and edit a named staff and voice selection', async t => {
  const h = await setup(t);
  const xml = staffRoleXml.replace('<voice>2</voice><type>eighth', '<voice>4</voice><type>eighth');
  const first = (await h.save({ label: 'Duo', xml })).artifacts![0]!.id;
  const layout = { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P', staves: [{ staff: 2, voices: ['2'] }] }] };
  const layoutRevision = await h.save({ revisionOf: first, expectedRevision: 0, edits: [{ type: 'set-layout', layout }] });
  assert.equal(layoutRevision.failed, undefined, layoutRevision.content);
  const artifactRef = layoutRevision.artifacts![0]!.id;
  const reading = await h.inspect(artifactRef, 'notes', { layoutId: 'desk' });
  const notes = JSON.parse(reading.content).notes as ScoreNote[];
  assert.deepEqual(notes.filter(note => note.kind === 'pitched').map(note => [note.id, note.staff, note.voice]), [['lower', 1, '2']]);

  const mcp = createScoreArtifactToolset({ ...h.input, actor: { kind: 'mcp', clientId: 'editor', clientName: 'Music editor' } });
  const result = await mcp.callTool({ id: 'edit', name: 'save_score_artifact',
    arguments: JSON.stringify({ revisionOf: artifactRef, expectedRevision: 1, layoutId: 'desk',
      edits: [{ type: 'set-clef', partId: 'P', staff: 1, measureIndex: 0, offset: '0', clef: 'tenor' }] }),
  });
  assert.equal(result.failed, undefined, result.content);
  const revised = result.artifacts![0]!.id;
  const read = await h.inspect(revised, 'declarations', { layoutId: 'desk' });
  assert.equal(read.failed, undefined, read.content);
  const clefs = JSON.parse((await h.inspect(revised, 'declarations')).content).declarations;
  assert.deepEqual(clefs.filter((declaration: { kind: string }) => declaration.kind === 'clef')
    .map((declaration: { staff: number; value: { clef: string } }) => [declaration.staff, declaration.value.clef]), [[1, 'treble'], [2, 'tenor']]);
  assert.deepEqual(JSON.parse((await h.inspect(revised, 'layouts')).content).layouts[0].layout, layout);
});

test('model staff distribution updates a linked part from the full score and keeps each head’s instrument', async t => {
  const h = await setup(t);
  const original = (await h.save({ label: 'Woodwinds', xml: routedPitchedXml })).artifacts![0]!.id;
  const layout = { id: 'upper', name: 'Upper', partIds: ['P'], partSelections: [{ partId: 'P', staves: [{ staff: 1, voices: ['1'] }] }] };
  const saved = await h.save({ revisionOf: original, expectedRevision: 0, edits: [{ type: 'set-layout', layout }] });
  assert.equal(saved.failed, undefined, saved.content);
  const ref = saved.artifacts![0]!.id;
  const read = async (id: string, layoutId?: string) => {
    const result = await h.inspect(id, 'notes', { layoutId });
    assert.equal(result.failed, undefined, result.content);
    const page = JSON.parse(result.content) as { documentRevision: number; notes: ScoreNote[] };
    return { revision: page.documentRevision, heads: page.notes.filter(n => n.at === '0' && n.kind === 'pitched') };
  };
  const before = await read(ref, layout.id);
  const split = { type: 'split-staves', noteIds: [before.heads.find(n => n.chord)!.id], upperStaff: 1, lowerStaff: 2, splitPitch: 64, lowerVoice: '3' };
  const request = { revisionOf: ref, expectedRevision: before.revision, edits: [split] };
  assert.equal((await h.save({ ...request, layoutId: layout.id })).failed, true);
  const result = await h.save(request);
  assert.equal(result.failed, undefined, result.content);
  const divided = result.artifacts![0]!.id;
  assert.deepEqual((await read(divided, layout.id)).heads.map(n => n.id), ['fl-chord']);
  const { heads, revision } = await read(divided);
  assert.deepEqual(heads.map(n => [n.id, n.instrumentId, n.staff, n.voice]).sort(), [
    ['cl-one', 'Cl', 2, '3'], ['fl-chord', 'Fl', 1, '1'], ['other-voice', 'Fl', 1, '2'],
  ]);
  const merged = await h.save({ revisionOf: divided, expectedRevision: revision,
    edits: [{ type: 'merge-staves', noteIds: before.heads.map(n => n.id), staff: 1 }] });
  assert.equal(merged.failed, undefined, merged.content);
  assert.deepEqual((await read(merged.artifacts![0]!.id, layout.id)).heads, before.heads);
  assert.deepEqual(await read(ref, layout.id), before);
});

test('a named passage save enforces its layout for model and MCP callers', async t => {
  const h = await setup(t);
  const first = await h.save({ label: 'Cross-staff', xml: linkedStaffScore().xml });
  const layout = { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P1', staves: [{ staff: 2 }] }] };
  const next = await h.save({ revisionOf: first.artifacts![0]!.id, expectedRevision: 0, edits: [{ type: 'set-layout', layout }] });
  assert.equal(next.failed, undefined, next.content);
  const params = { action: 'save', artifactRef: next.artifacts![0]!.id, expectedRevision: 1,
    label: 'Complete tie', noteIds: ['attack'], anchorNoteId: 'attack' };
  for (const actor of [h.input.actor, { kind: 'mcp', clientId: 'editor', clientName: 'Music editor' } as const]) {
    const tool = createScoreArtifactToolset({ ...h.input, actor });
    const call = (args: Record<string, unknown>) => tool.callTool({ id: 'save-passage', name: 'score_passage_library', arguments: JSON.stringify(args) });
    const rejected = await call({ ...params, layoutId: 'desk' });
    assert.equal(rejected.failed, true);
    assert.match(rejected.content, /use the complete event/i);
    const saved = await call(params);
    assert.equal(saved.failed, undefined, saved.content);
    assert.equal(typeof JSON.parse(saved.content).id, 'string');
  }
});

test('model and MCP use native pitched instrument IDs to revise the same score', async t => {
  const h = await setup(t);
  const saved = await h.save({ label: 'Woodwinds', xml: routedPitchedXml });
  const ref = saved.artifacts![0]!.id;
  const parts = JSON.parse((await h.inspect(ref, 'parts')).content).parts;
  assert.deepEqual(parts[0].pitchedInstruments.map((instrument: {id: string}) => instrument.id), ['Cl', 'Fl']);
  const edit = (instrumentId?: string) => ({
    type: 'insert-event', position: { partId: 'P', measureIndex: 0, offset: '2', staff: 1, voice: '1' },
    duration: { value: 'quarter', dots: 0 },
    content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'B', octave: 4 }, ...(instrumentId ? { instrumentId } : {}) }] },
  });
  const external = createScoreArtifactToolset({ ...h.input, actor: { kind: 'mcp', clientId: 'score-editor', clientName: 'Score editor' } });
  const mcp = (instrumentId: string) => external.callTool({ id: 'routed-note', name: 'save_score_artifact',
    arguments: JSON.stringify({ revisionOf: ref, expectedRevision: 0, edits: [edit(instrumentId)] }) });
  assert.equal((await h.save({ revisionOf: ref, expectedRevision: 0, edits: [edit()] })).failed, true);
  assert.equal((await mcp('Keys')).failed, true);
  assert.equal((await listScoreArtifacts(h.input.storageDirectory, h.input.sessionId)).artifacts.length, 1);
  const model = await h.save({ revisionOf: ref, expectedRevision: 0, edits: [edit('Cl')] });
  const client = await mcp('Fl');
  assert.equal(model.failed, undefined, model.content);
  assert.equal(client.failed, undefined, client.content);
  for (const [result, channel, instrumentId] of [[model,0,'Cl'], [client,1,'Fl']] as const) {
    const revision = result.artifacts![0]!.id;
    const read = await readScoreArtifact(h.input.storageDirectory, h.input.sessionId, revision);
    const notes = JSON.parse((await h.inspect(revision, 'notes')).content).notes as ScoreNote[];
    assert.equal(notes.find(note => note.at === '2' && note.kind === 'pitched')?.instrumentId, instrumentId);
    assert.deepEqual((await routedPitchedMidi(read.document)).notes.filter(note => note[0] === 2), [[2,channel,71]]);
  }
  const conversion = await external.callTool({ id:'convert-rest', name:'save_score_artifact', arguments:JSON.stringify({
    revisionOf:ref, expectedRevision:0, edits:[{type:'set-pitch',noteId:'gap',pitch:{step:'F',octave:4},instrumentId:'Fl'}],
  }) });
  assert.equal(conversion.failed, undefined, conversion.content);
  const after = JSON.parse((await h.inspect(conversion.artifacts![0]!.id, 'notes')).content).notes as ScoreNote[];
  const converted = after.find(note => note.id === 'gap');
  assert.deepEqual([converted?.kind,converted?.instrumentId,converted?.duration], ['pitched','Fl','3']);

  const withAssignment = (await h.save({
    label:'Assigned rests',
    xml:routedPitchedXml.replace('id="gap"><rest/><duration>3</duration>', 'id="gap"><rest/><duration>3</duration><instrument id="Fl"/>'),
  })).artifacts![0]!.id;
  const inherited = await external.callTool({ id:'inherit-rest',name:'save_score_artifact',arguments:JSON.stringify({
    revisionOf:withAssignment, expectedRevision:0, edits:[{type:'set-pitch',noteId:'gap',pitch:{step:'F',octave:4}}],
  }) });
  assert.equal(inherited.failed,undefined,inherited.content);
  const native = await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,inherited.artifacts![0]!.id);
  assert.deepEqual((await routedPitchedMidi(native.document)).notes.filter(note=>note[0]===1),[[1,1,65]]);
});

test('a model revision reassigns a written Clip note without changing the capture backing', async t => {
  const h = await setup(t), initial = await routedClipPitchedScore(true), editor = await createScoreEditor(initial);
  const partId = inspectScoreDocument(initial).parts[0]!.id;
  const lane = {partId,staff:1,voice:'2'}, at = {partId,measureIndex:0,offset:'1'};
  const written = await editor.apply([{ type:'insert-event', position:{...lane,...at}, duration:{value:'quarter',dots:0},
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4},instrumentId:'Fl'}]} }],0);
  const anchor = written.selection[0]!;
  const original = await saveScoreArtifact(h.input.storageDirectory,h.input.sessionId,{label:'Clip routes',document:written.document,source:{kind:'editor'}});
  const next = await h.save({revisionOf:original.id,expectedRevision:1,edits:[{type:'transform-events',mode:'move',noteIds:[anchor],
    anchorNoteId:anchor,target:{...at,offset:'2'},lanes:[{from:lane,to:{...lane,instrumentId:'Ob'}}]}]});
  assert.equal(next.failed,undefined,next.content);
  const saved = await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,next.artifacts![0]!.id);
  assert.equal(inspectScoreDocument(saved.document).notes.find(note=>note.id===anchor)?.instrumentId,'Ob');
  assert.deepEqual((await routedPitchedMidi(saved.document)).notes,[[0,0,60],[2,1,62]]);
  assert.equal(saved.document.version,2);
  assert.deepEqual(saved.document.groups,initial.groups);
  assert.deepEqual(saved.document.bindings,initial.bindings);
  const retained = await readScoreArtifact(h.input.storageDirectory,h.input.sessionId,original.id);
  assert.deepEqual(retained.document,written.document);
});
