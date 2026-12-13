import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readScoreArtifactDiff, readScoreArtifactDiffLocation } from '../../../src/app/score/artifact-diff.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectNotation } from '../../../src/score/project-notation.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { arrangeScore, appendScoreSource, projectFromLeaf, scoreLayoutView, scoreOwnerView } from '../../../src/score/project.js';
import type { ScoreLayoutDiffSide, ScoreNotationDiffAnnotation } from '../../../src/score/notation-version-diff.js';
import type { ProjectTempoEvent } from '../../../src/score/types.js';
import type { ScoreDiffNote } from '../../../src/score/note-version-diff.js';
import { applyLeafScoreEdits } from '../../../src/score/leaf-transaction.js';
import type { ScoreOwnerDocument } from '../../../src/score/project.js';
import { deleteStoredSessionArtifacts } from '../../../src/storage/delete-artifacts.js';
import { MEDIA_DIRECTORY_NAME } from '../../../src/storage/media-files.js';
import { readScoreArtifact, saveScoreArtifact, SCORE_ARTIFACT_ROOT, ScoreArtifactStorageError } from '../../../src/storage/score-artifacts.js';
import { listScoreDrafts } from '../../../src/storage/score-drafts.js';
import { createSession } from '../../../src/storage/sessions.js';
import { removeStoredEntry, writeStoredBytes } from '../../../src/storage/sqlite.js';
import { isScoreNotationDiffRow } from '../../../src/ui/client/wire-contracts/score-notation-diff.js';
import { isScoreArtifactDiff, isScoreArtifactDiffLocation } from '../../../src/ui/client/wire-contracts/score-artifact-diff.js';
import { scoreNotationDiffProjectFixture, scoreRepeatedTextVersions, scoreVersionDiffLeafFixture } from '../../score/support/score-version-diff.js';

test('a cropped occurrence diff preserves its written member offset and its readable source address',async t=>{
  const h=await fixture(t),{owner,sourceId,localNoteId,displayId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  const marked=await editor.apply([{type:'add-review-comment',text:'Held note',target:[{kind:'note',noteId:localNoteId}]}],0,{sourceId});
  const left=await h.save(marked.document),id=marked.createdCommentIds![0]!;
  const scoped=await editor.apply([{type:'update-review-comment',commentId:id,target:[{kind:'note',noteId:displayId}]}],1);
  const right=await h.save(scoped.document,left.id),diff=await readScoreArtifactDiff({storageDirectory:h.storageDirectory,signal:h.signal,sessionId:h.sessionId,artifactRef:right.id,scope:'review-comments'});
  const row=diff.rows[0]!;assert.equal(row.kind,'modified');
  const old=row.before.anchors[0]!,now=row.after.anchors[0]!;
  assert.equal(old.kind==='note'&&old.offset,'0');assert.equal(now.kind==='note'&&now.offset,'1');
  assert.equal(old.origin?.occurrenceNumber,undefined);assert.equal(now.origin?.occurrenceNumber,1);
  assert.equal(now.origin?.sourceName,'Guitar');assert.equal(now.origin?.native?.partId,'P');
  assert.equal(now.origin?.native?.measureIndex,0);assert.equal(now.origin?.native?.offset,'0');
});

test('comment-only versions have independent counts and exact historical locations, including promotion',async t=>{
  const h=await fixture(t),editor=await createScoreOwnerEditor(h.before);
  const position={partId:'P1',staff:1,measureIndex:0,offset:'0'};
  const first=await editor.apply([{type:'add-review-comment',text:'Earlier',target:[{kind:'point',position}]}],h.before.revision);
  const id=first.createdCommentIds![0]!,left=await h.save(first.document,h.base.id);
  const next=await editor.apply([{type:'update-review-comment',commentId:id,text:'Later'}],first.document.revision);
  const right=await h.save(next.document,left.id),pair={storageDirectory:h.storageDirectory,sessionId:h.sessionId,signal:h.signal,artifactRef:right.id,baseArtifactRef:left.id};
  assert.equal((await readScoreArtifactDiff(pair)).total,0);
  const diff=await readScoreArtifactDiff({...pair,scope:'review-comments'});
  assert.deepEqual(diff.counts,{added:0,removed:0,modified:1,unchanged:0});
  for(const side of ['before','after'] as const){
    const located=await readScoreArtifactDiffLocation({...pair,side,target:{kind:'review-comment',commentId:id}});
    assert.equal(located.comment.text,side==='before'?'Earlier':'Later');assert.deepEqual(located.comment.markers[0]?.position,position);
  }
  if(next.document.version===3)assert.fail();
  const promoted=await h.save(appendScoreSource(next.document,h.before),right.id);
  const same=await readScoreArtifactDiff({...pair,artifactRef:promoted.id,baseArtifactRef:right.id,scope:'review-comments'});
  assert.equal(same.total,0);assert.equal(same.counts.unchanged,1);
});

async function fixture(t: test.TestContext) {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'live-smith-score-artifact-diff-'));
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const makeSession = () => createSession(storageDirectory, { title: 'Trio', projectKey: 'set',
    scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const { id: sessionId } = await makeSession();
  const { signal } = new AbortController();
  const save = (document: ScoreOwnerDocument, revisionOf?: string, owner = sessionId) =>
    saveScoreArtifact(storageDirectory, owner, { document, label: 'Trio', source: { kind: 'editor' }, ...(revisionOf ? { revisionOf } : {}) });
  const { before, after } = scoreVersionDiffLeafFixture();
  const base = await save(before);
  const target = await save(after, base.id);
  return { storageDirectory, sessionId, signal, makeSession, save, before, after, base, target, artifactRef: target.id };
}

test('score differences keep the exact parent, direction and sibling versions', async t => {
  const h = await fixture(t);
  const { storageDirectory, sessionId, signal, base, target, artifactRef } = h;
  const input = { storageDirectory, sessionId, signal, artifactRef };
  const sibling = await h.save(applyLeafScoreEdits(h.before, [{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'E', octave: 4 } }]).document, base.id);
  const defaultPage = await readScoreArtifactDiff(input);
  assert.deepEqual([defaultPage.baseArtifactRef, defaultPage.baseVersion, defaultPage.version, defaultPage.limit], [base.id, 1, 2, 64]);
  assert.deepEqual(defaultPage.counts, { added: 0, removed: 0, modified: 1, incomparable: 0, unchanged: 0 });
  const reverse = await readScoreArtifactDiff({ ...input, artifactRef: base.id, baseArtifactRef: target.id });
  const [reversed] = reverse.rows;
  assert.ok(reversed?.kind === 'modified');
  assert.deepEqual([reverse.baseVersion, reverse.version, reversed.before.pitch, reversed.after.pitch],
    [2, 1, { kind: 'pitched', step: 'D', octave: 4 }, { kind: 'pitched', step: 'C', octave: 4 }]);
  const branch = await readScoreArtifactDiff({ ...input, baseArtifactRef: sibling.id, limit: 1 });
  const [changed] = branch.rows;
  assert.ok(changed?.kind === 'modified');
  assert.deepEqual([branch.baseArtifactRef, branch.total, changed.before.pitch, changed.after.pitch],
    [sibling.id, 1, { kind: 'pitched', step: 'E', octave: 4 }, { kind: 'pitched', step: 'D', octave: 4 }]);
  const emptyPage = await readScoreArtifactDiff({ ...input, baseArtifactRef: sibling.id, offset: 1, limit: 1 });
  assert.equal(emptyPage.total, 1);
  assert.deepEqual(emptyPage.rows, []);
  assert.equal(Object.hasOwn(emptyPage, 'documentInfoChanges'), false);

  const location = await readScoreArtifactDiffLocation({ ...input, baseArtifactRef: sibling.id, side: 'before', noteId: changed.before.noteId });
  assert.deepEqual([location.baseArtifactRef, location.side, location.note.pitch], [sibling.id, 'before', changed.before.pitch]);
  for (const artifact of [base, target, sibling]) {
    assert.deepEqual((await readScoreArtifact(storageDirectory, sessionId, artifact.id)).artifact, artifact);
  }
  assert.deepEqual(await listScoreDrafts(storageDirectory, sessionId), []);
});

test('score pair admission rejects the same version, an unrelated work and another Session', async t => {
  const { storageDirectory, sessionId, signal, base, target, after, save, makeSession } = await fixture(t);
  const unrelated = await save(after);
  const foreign = await save(after, undefined, (await makeSession()).id);
  const input = { storageDirectory, sessionId, signal, artifactRef: target.id };
  await assert.rejects(readScoreArtifactDiff({ ...input, artifactRef: base.id }), /no source version/u);
  await assert.rejects(readScoreArtifactDiff({ ...input, baseArtifactRef: target.id }), /different score version/u);
  await assert.rejects(readScoreArtifactDiff({ ...input, baseArtifactRef: unrelated.id }), /same work/u);
  await assert.rejects(readScoreArtifactDiff({ ...input, baseArtifactRef: foreign.id }), ScoreArtifactStorageError);
  for (const noteId of ['missing', 'melody']) {
    await assert.rejects(readScoreArtifactDiffLocation({ ...input, side: 'after', noteId,
      ...(noteId === 'melody' ? { sourceId: 'foreign-source' } : {}) }), /note is unavailable/u);
  }
});

for (const failure of ['missing', 'corrupt', 'deleted', 'missing file'] as const) {
  test(`score comparison keeps an unavailable parent explicit (${failure})`, async t => {
    const { storageDirectory, sessionId, signal, base, target, after, save } = await fixture(t);
    const sibling = await save(after, base.id);
    const root = `${SCORE_ARTIFACT_ROOT}/${sessionId}`;
    if (failure === 'missing') await removeStoredEntry(storageDirectory, `${root}/versions/${base.id}.json`);
    if (failure === 'corrupt') await writeStoredBytes(storageDirectory, `${root}/documents/${base.id}.json`, Buffer.from('{}'), { storage: 'file' });
    if (failure === 'deleted') await deleteStoredSessionArtifacts(storageDirectory, sessionId, { artifact: { kind: 'score', id: base.id }, scope: 'version' }, () => {});
    if (failure === 'missing file') await rm(join(storageDirectory, MEDIA_DIRECTORY_NAME, base.sha256));
    const input = { storageDirectory, sessionId, signal, artifactRef: target.id };
    await assert.rejects(readScoreArtifactDiff(input), ScoreArtifactStorageError);
    await assert.rejects(readScoreArtifactDiffLocation({ ...input, side: 'after', noteId: 'melody' }), ScoreArtifactStorageError);
    const explicit = await readScoreArtifactDiff({ ...input, baseArtifactRef: sibling.id });
    assert.equal(explicit.baseArtifactRef, sibling.id);
  });
}

test('saved leaf information uses exact XML, ordered authors and empty work titles in both directions', async t => {
  const h = await fixture(t);
  const title = 'First line\n\n  Second line ' + 'a'.repeat(260);
  const leaf = (work: string, subtitle: string, authors: string[], lyricists: string[], rights: string, movement: string) =>
    importScoreDocument(h.before.xml
      .replace('<work-title>Trio</work-title>', `<work-title>${work}</work-title>`)
      .replace('<part-list>', `<movement-title>${movement}</movement-title><identification>
        ${authors.map(name => `<creator type="composer">${name}</creator>`).join('')}
        ${lyricists.map(name => `<creator type="lyricist">${name}</creator>`).join('')}
        <rights>${rights}</rights><rights xml:lang="fr">Droits locaux</rights></identification>
        <credit><credit-type>subtitle</credit-type><credit-words>${subtitle}</credit-words></credit><part-list>`));
  const authored = leaf(title, 'Evening\n version', ['Ada', 'Bea\n  C.', 'Ada'], ['Dee'], 'Line 1\n\nLine 2', 'Movement I');
  const cleared = leaf('', '', ['Ada', 'Ada', 'Bea\n  C.'], [], '', 'Movement II');
  const base = await h.save(authored);
  const target = await h.save(cleared, base.id);
  assert.notEqual(base.title, title);
  const input = { ...h, artifactRef: target.id };
  const before = { kind: 'leaf', fields: { title, subtitle: 'Evening\n version',
    composers: ['Ada', 'Bea\n  C.', 'Ada'], lyricists: ['Dee'], copyright: 'Line 1\n\nLine 2' } };
  const after = { kind: 'leaf', fields: { title: '', subtitle: '', composers: ['Ada', 'Ada', 'Bea\n  C.'], lyricists: [], copyright: '' } };
  const forward = await readScoreArtifactDiff(input);
  assert.deepEqual(forward.documentInfoChanges, [{ kind: 'work', before, after }]);
  assert.deepEqual(forward.counts, { added: 0, removed: 0, modified: 0, incomparable: 0, unchanged: 1 });
  const reverse = await readScoreArtifactDiff({ ...input, artifactRef: base.id, baseArtifactRef: target.id });
  assert.deepEqual(reverse.documentInfoChanges, [{ kind: 'work', before: after, after: before }]);
  const movement = await h.save(importScoreDocument(cleared.xml.replace('Movement II', 'Movement III')), target.id);
  assert.deepEqual((await readScoreArtifactDiff({ ...input, artifactRef: movement.id })).documentInfoChanges, []);
});

test('saved leaf catalogs compare authored titles', async t => {
  const h = await fixture(t);
  const leaf = importScoreDocument(h.before.xml.replace('<work-title>Trio</work-title>', '<work-number>7</work-number>')
    .replace('<part-list>', '<movement-title>First\n movement</movement-title><part-list>'));
  const base = await h.save(leaf);
  const target = await h.save(h.before, base.id);
  const changed = await readScoreArtifactDiff({ ...h, artifactRef: target.id });
  assert.deepEqual(changed.documentInfoChanges, [{ kind: 'work',
    before: { kind: 'leaf', fields: { title: 'First\n movement' } },
    after: { kind: 'leaf', fields: { title: 'Trio' } } }]);
});

test('project information and same-name native sources keep their own saved identities and order', async t => {
  const h = await fixture(t);
  const old = appendScoreSource(h.before, h.before);
  const [keep, remove] = old.sources;
  assert.ok(keep && remove);
  const { sources: _sources, occurrences: _occurrences, ...project } = old;
  const sourceDocument = importScoreDocument(keep.document.xml.replace('<part-list>',
    '<credit><credit-type>subtitle</credit-type><credit-words>Native\n Subtitle</credit-words></credit><part-list>'));
  const added = importScoreDocument(h.before.xml.replace('<work-title>Trio</work-title>', '<work-title/>'));
  const next = appendScoreSource({ ...project, documentInfo: { composers: ['Project author'] },
    sources: [{ ...keep, document: sourceDocument }], occurrences: [old.occurrences[0]!] }, added);
  const newSource = next.sources[1]!;
  const base = await h.save(old);
  const target = await h.save(next, base.id);
  const diff = await readScoreArtifactDiff({ ...h, artifactRef: target.id });
  const expected = [
    { kind: 'work', before: { kind: 'project', fields: { composers: [] } }, after: { kind: 'project', fields: { composers: ['Project author'] } } },
    { kind: 'source', sourceId: keep.id, before: { index: 0, title: 'Trio', fields: { subtitle: '' } },
      after: { index: 0, title: 'Trio', fields: { subtitle: 'Native\n Subtitle' } } },
    { kind: 'source', sourceId: newSource.id, after: { index: 1, title: '', fields: {} } },
    { kind: 'source', sourceId: remove.id, before: { index: 1, title: 'Trio', fields: { title: 'Trio' } } },
  ];
  assert.deepEqual(diff.documentInfoChanges, expected);
  const reverse = await readScoreArtifactDiff({ ...h, artifactRef: base.id, baseArtifactRef: target.id });
  assert.deepEqual(reverse.documentInfoChanges, [expected[0]!, expected[1]!, expected[3]!, expected[2]!].map(({ before, after, ...rest }) =>
    ({ ...rest, ...(after ? { before: after } : {}), ...(before ? { after: before } : {}) })));
  const arranged = await arrangeScore(next, [
    { type: 'remove-occurrence', occurrenceId: next.occurrences[1]!.id },
    { type: 'place-occurrence', sourceId: keep.id, at: '4' },
  ]);
  const layout = await h.save({ ...arranged, layouts: [{ id: 'part-layout', name: 'Reading part' }] }, target.id);
  assert.deepEqual((await readScoreArtifactDiff({ ...h, artifactRef: layout.id })).documentInfoChanges, []);
});

test('fresh promotions keep independent information sources and share the original note lineage', async t => {
  const h = await fixture(t);
  const first = appendScoreSource(h.before, h.before);
  const second = appendScoreSource(h.after, h.before);
  const base = await h.save(first, h.base.id);
  const target = await h.save(second, h.base.id);
  const promoted = await readScoreArtifactDiff({ ...h, artifactRef: base.id });
  assert.deepEqual(promoted.documentInfoChanges, first.sources.map((source, index) => ({
    kind: 'source', sourceId: source.id, after: { index, title: 'Trio', fields: { title: 'Trio' } },
  })));
  const compared = { storageDirectory: h.storageDirectory, sessionId: h.sessionId, signal: h.signal, artifactRef: target.id, baseArtifactRef: base.id };
  const siblings = await readScoreArtifactDiff(compared);
  assert.deepEqual(siblings.documentInfoChanges, [
    ...second.sources.map((source, index) => ({ kind: 'source', sourceId: source.id, after: { index, title: 'Trio', fields: { title: 'Trio' } } })),
    ...first.sources.map((source, index) => ({ kind: 'source', sourceId: source.id, before: { index, title: 'Trio', fields: { title: 'Trio' } } })),
  ]);
  const row = siblings.rows.find(entry => entry.kind === 'modified');
  assert.ok(row?.kind === 'modified');
  for (const side of ['before', 'after'] as const) {
    const { sourceId, noteId, pitch }: ScoreDiffNote = row[side];
    assert.ok(sourceId);
    const located: { note: ScoreDiffNote } = await readScoreArtifactDiffLocation({ ...compared, side, sourceId, noteId });
    assert.deepEqual([located.note.sourceId, located.note.pitch], [sourceId, pitch]);
  }
});

test('saved notation locations resolve only the exact native, project or layout object on the chosen side', async t => {
  const h = await fixture(t);
  const { before, after, partId, sourceId } = await scoreNotationDiffProjectFixture();
  const a = await h.save(before), b = await h.save(after, a.id);
  const pair = { storageDirectory: h.storageDirectory, sessionId: h.sessionId, artifactRef: b.id, baseArtifactRef: a.id, signal: h.signal };
  const diff = await readScoreArtifactDiff({ ...pair, scope: 'markings-tempo-layouts' });
  const phrase = diff.rows.find(row => row.category === 'annotation' && row.kind === 'modified' && row.after.content.kind === 'words');
  const tempo = diff.rows.find(row => row.category === 'project-tempo');
  const boundary = diff.rows.find(row => row.category === 'layout' && row.field === 'break');
  assert.ok(phrase?.category === 'annotation' && phrase.kind === 'modified');
  assert.ok(tempo?.category === 'project-tempo' && tempo.kind === 'modified');
  assert.ok(boundary?.category === 'layout' && boundary.field === 'break');
  for (const side of ['before', 'after'] as const) {
    const owner = side === 'before' ? before : after;
    const mark: ScoreNotationDiffAnnotation = phrase[side];
    const event: ProjectTempoEvent = tempo[side];
    const layout: ScoreLayoutDiffSide = boundary[side];
    const annotation = await readScoreArtifactDiffLocation({ ...pair, side, target: mark.target });
    assert.deepEqual([annotation.target, annotation.document.xml, annotation.position?.measureIndex],
      [mark.target, scoreOwnerView(owner, sourceId).xml, side === 'before' ? 0 : 1]);
    const timing = await readScoreArtifactDiffLocation({ ...pair, side, target: { kind: 'project-tempo', eventId: event.id } });
    assert.equal(timing.document.xml, scoreOwnerView(owner).xml);
    assert.deepEqual([timing.position?.partId, timing.position?.measureIndex, timing.position?.offset], [partId, 0, event.at]);
    assert.ok(inspectScoreDocument(timing.document).annotations.some(mark => mark.kind === 'tempo' && Number(mark.value?.perMinute) === event.bpm));
    const locatedLayout = await readScoreArtifactDiffLocation({ ...pair, side, target: layout.target });
    assert.deepEqual(Object.keys(locatedLayout.document).sort(), ['format', 'pitchView', 'revision', 'version', 'xml']);
    assert.equal(locatedLayout.document.xml, scoreLayoutView(owner, 'reading').xml);
    assert.equal(locatedLayout.position?.measureIndex, side === 'before' ? 1 : undefined);
  }
  for (const target of [
    { ...phrase.after.target, sourceId: 'other-source' },
    { ...phrase.after.target, ordinal: 100 },
    { ...phrase.after.target, annotationKind: 'tempo' as const },
    { kind: 'project-tempo' as const, eventId: 'other-tempo' },
    { kind: 'layout' as const, layoutId: 'discarded' },
    { kind: 'layout' as const, layoutId: 'full-score' },
    boundary.before.target,
  ]) await assert.rejects(readScoreArtifactDiffLocation({ ...pair, side: 'after', target }), /location is unavailable/u);
  const saved = await readScoreArtifact(h.storageDirectory, h.sessionId, b.id, h.signal);
  assert.deepEqual(saved.document, after);
});

test('full-score layout differences open both versions, with boundaries only where saved', async t => {
  const h = await fixture(t);
  const source = createScoreDocument({ title: 'Book', parts: [{ id: 'P', presetId: 'flute' }],
    measures: 5, meter: { beats: 4, beatType: 4 } });
  const before = projectFromLeaf(source), editor = await createScoreOwnerEditor(before);
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const frontMatter = { cover:true, blankPages:2 } as const;
  const pageOverrides = [{ pageNumber: 4, paper: 'a3' as const, orientation: 'landscape' as const, margins: { top: 8, right: 9, bottom: 10, left: 11 } }];
  const measureSpacing = [{partId,measureIndex:1,percent:100}];
  await editor.apply([{type:'set-layout',layout:{id:'full-score',name:'Conductor',frontMatter,pageOverrides,
    breaks:[{partId,measureIndex:2,kind:'page'}],measureSpacing,multiMeasureRests:{splitBefore:[{partId,measureIndex:3}]}}}],before.revision);
  const after = editor.snapshot(), left = await h.save(before), right = await h.save(after,left.id);
  const pair = { storageDirectory:h.storageDirectory,sessionId:h.sessionId,signal:h.signal,artifactRef:right.id,baseArtifactRef:left.id };
  const diff = await readScoreArtifactDiff({...pair,scope:'markings-tempo-layouts'});
  assert.ok(isScoreArtifactDiff(JSON.parse(JSON.stringify(diff))));
  assert.deepEqual(diff.rows.map(row=>row.category==='layout' && row.field),
    ['page-override','cover','blankPages','break-mode','break','multi-measure-rests','rest-split','measure-spacing']);
  for (const row of diff.rows) {
    assert.ok(row.category==='layout' && row.kind==='modified');
    for (const side of ['before','after'] as const) {
      const target: ScoreLayoutDiffSide['target'] = row[side].target;
      assert.equal(target.layoutId,'full-score');
      const location = await readScoreArtifactDiffLocation({...pair,side,target});
      assert.ok(isScoreArtifactDiffLocation(JSON.parse(JSON.stringify(location))));
      assert.deepEqual(location.document.frontMatter,side==='after' ? frontMatter : undefined);
      assert.deepEqual(location.document.pageOverrides,side==='after' ? pageOverrides : undefined);
      assert.deepEqual(location.document.measureSpacing,side==='after' ? measureSpacing : undefined);
      assert.equal(location.document.xml,scoreLayoutView(side==='after' ? after : before).xml);
      const measure: number | undefined = row.field==='measure-spacing' ? 1 : row.field==='break' ? 2 : row.field==='rest-split' ? 3 : undefined;
      assert.equal(location.position?.measureIndex,side==='after' ? measure : undefined);
    }
    if (row.after.target.boundary)
      await assert.rejects(readScoreArtifactDiffLocation({...pair,side:'before',target:row.after.target}),/location is unavailable/u);
  }
  await assert.rejects(readScoreArtifactDiffLocation({...pair,side:'after',target:{kind:'layout',layoutId:'full-score',
    boundary:{kind:'measure-spacing',partId,measureIndex:2}}}),/location is unavailable/u);
});

test('an unreachable project tempo returns its immutable full score without an approximate anchor', async t => {
  const h = await fixture(t);
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>' +
    '<part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
    '<note><grace make-time="2"/><pitch><step>D</step><octave>4</octave></pitch></note>' +
    '<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>');
  const project = projectFromLeaf(source);
  Object.assign(project.occurrences[0]!, { sourceStart: '1/2', sourceEnd: '3' });
  project.timing = { tempo: [{ id: 'opening', at: '0', bpm: 72 }, { id: 'inner', at: '1', bpm: 100 }, { id: 'later', at: '2', bpm: 96 }] };
  const current = await h.save(project, h.base.id);
  const result = await readScoreArtifactDiffLocation({
    storageDirectory: h.storageDirectory, sessionId: h.sessionId, artifactRef: current.id, signal: h.signal,
    side: 'after', target: { kind: 'project-tempo', eventId: 'inner' },
  });
  assert.equal(result.document.xml, scoreOwnerView(project).xml);
  assert.equal(Object.hasOwn(result, 'position'), false);
  assert.equal(Object.hasOwn(result.document, 'diagnostics'), false);
});

test('saved equal generated marks retain their own hidden reference and deletion differs from revealing text', async t => {
  const { storageDirectory, sessionId, signal, save } = await fixture(t);
  const documents = await scoreRepeatedTextVersions();
  const before = await save(documents.before), edited = await save(documents.edited, before.id);
  const deleted = await save(documents.deleted, edited.id), revealed = await save(documents.revealed, edited.id);
  const input = { storageDirectory, sessionId, signal, scope: 'markings-tempo-layouts' as const };
  async function compare(baseArtifactRef: string, artifactRef: string) {
    const page: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiff({ ...input, baseArtifactRef, artifactRef })));
    assert.ok(isScoreArtifactDiff(page) && page.scope === 'markings-tempo-layouts');
    return page;
  }
  for (const [baseline, current] of [[before, edited], [edited, before]] as const) {
    const page = await compare(baseline.id, current.id);
    assert.deepEqual(page.counts, { added: 0, removed: 0, modified: 1 });
    const [row] = page.rows;
    assert.ok(row?.category === 'annotation' && row.kind === 'modified');
    assert.deepEqual([row.changed, row.before.target.ordinal, row.after.target.ordinal], [['content'], 0, 0]);
    const text = (baseline === before ? ['Legato', 'Dolente'] : ['Dolente', 'Legato']).map(text => ({ kind: 'words', text }));
    assert.deepEqual([row.before.content, row.after.content], text);
  }
  assert.deepEqual(inspectScoreDocument(scoreOwnerView(documents.deleted)).annotations.map(mark => mark.id), [documents.untouchedId]);
  for (const [baseline, current, missing] of [[edited, deleted, 'after'], [deleted, edited, 'before']] as const) {
    const page = await compare(baseline.id, current.id);
    assert.deepEqual(page.counts, { added: Number(missing === 'before'), removed: Number(missing === 'after'), modified: 1 });
    const visibility = page.rows.find(row => row.category === 'layout' && row.field === 'hidden-word');
    assert.ok(visibility?.category === 'layout' && visibility.field === 'hidden-word');
    const existing = missing === 'before' ? 'after' : 'before';
    assert.equal(visibility[missing].value, null);
    assert.deepEqual([visibility[existing].value?.text, visibility[existing].value?.hidden], ['Dolente', true]);
    const preview: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiffLocation({ storageDirectory, sessionId, signal,
      artifactRef: current.id, baseArtifactRef: baseline.id, side: missing, target: visibility[missing].target })));
    assert.ok(isScoreArtifactDiffLocation(preview) && 'target' in preview && !('comment' in preview));
    assert.equal(preview.position, undefined);
    assert.equal(preview.document.xml, scoreLayoutView(documents.deleted, documents.layoutId).xml);
    assert.deepEqual(inspectScoreDocument(preview.document).annotations.map(mark => mark.id), [documents.untouchedId]);
  }
  const page = await compare(edited.id, revealed.id);
  assert.deepEqual(page.counts, { added: 0, removed: 0, modified: 1 });
  const [visibility] = page.rows;
  assert.ok(visibility?.category === 'layout' && visibility.field === 'hidden-word');
  assert.deepEqual([visibility.before.value?.hidden, visibility.after.value?.hidden, visibility.after.value?.text], [true, false, 'Dolente']);
});

test('saved layouts pair by native and lane identities when a leaf part uses a projected part ID', async t => {
  const { storageDirectory, sessionId, signal, save, before: seed } = await fixture(t);
  const currentSourceId = 'original-source';
  const first = projectFromLeaf(seed, { currentSourceId });
  const leafCello = projectNotation(first).displayId(first.occurrences[0]!.id, 'P1')!;
  const leaf = importScoreDocument(seed.xml.replace('</part-list>', '<score-part id="' + leafCello + '"><part-name>Cello</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="' + leafCello + '"><measure number="A"><attributes><divisions>3</divisions></attributes>' +
      '<note><rest/><duration>1</duration></note></measure></part></score-partwise>'));
  const settings = (partId: string) => {
    const boundary = { partId, measureIndex: 0 };
    return { id: 'players', name: 'Players', partIds: [partId],
      breaks: [{ ...boundary, kind: 'page' as const }], multiMeasureRests: { splitBefore: [boundary] } };
  };
  const leafEditor = await createScoreOwnerEditor(leaf);
  await leafEditor.apply([{ type: 'set-layout', layout: settings(leafCello) }], leaf.revision);
  const leafLayout = leafEditor.snapshot();
  assert.ok(leafLayout.version !== 3);
  const project = projectFromLeaf(leafLayout, { currentSourceId });
  const displayFlute = projectNotation(project).displayId(project.occurrences[0]!.id, 'P1')!;
  assert.equal(displayFlute, leafCello);
  const projectEditor = await createScoreOwnerEditor(project);
  await projectEditor.apply([{ type: 'set-layout', layout: settings(displayFlute) }], project.revision);
  const modified = projectEditor.snapshot();

  const a = await save(leafLayout), b = await save(project, a.id), c = await save(modified, b.id);
  const input = { storageDirectory, sessionId, signal, scope: 'markings-tempo-layouts' as const };
  async function compare(baseArtifactRef: string, artifactRef: string) {
    const page: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiff({ ...input, baseArtifactRef, artifactRef })));
    assert.ok(isScoreArtifactDiff(page) && page.scope === 'markings-tempo-layouts');
    return page;
  }
  assert.equal((await compare(a.id, b.id)).total, 0);
  assert.equal((await compare(b.id, a.id)).total, 0);
  for (const [baseline, current, beforeName, afterName] of [[a, c, 'Cello', 'Flute'], [c, a, 'Flute', 'Cello'], [b, c, 'Cello', 'Flute']] as const) {
    const diff = await compare(baseline.id, current.id);
    const rows = diff.rows.filter(row => row.category === 'layout');
    assert.deepEqual([diff.counts, rows.map(row => row.field)], [
      { added: 0, removed: 0, modified: 6 }, ['member', 'member', 'break', 'break', 'rest-split', 'rest-split'],
    ]);
    const members = rows.filter(row => row.field === 'member');
    assert.deepEqual(members.map(row => [row.before.value.part.partName, row.after.value.part.partName]).sort(),
      [['Cello', 'Cello'], ['Flute', 'Flute']]);
    for (const [side, name] of [['before', beforeName], ['after', afterName]] as const) {
      const targets = rows.flatMap(row => row.kind === 'modified' && row[side].target.boundary ? [row[side].target] : []);
      assert.deepEqual(targets.map(target => target.boundary?.kind), ['break', 'rest-split']);
      for (const target of targets) {
        const preview: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiffLocation({ storageDirectory, sessionId, signal,
          artifactRef: current.id, baseArtifactRef: baseline.id, side, target })));
        assert.ok(isScoreArtifactDiffLocation(preview) && 'target' in preview && !('comment' in preview));
        assert.deepEqual(inspectScoreDocument(preview.document).parts.map(part => part.name), [name]);
        assert.deepEqual([preview.position?.partId, preview.position?.measureIndex], [target.boundary?.partId, 0]);
      }
    }
  }
});

test('saved layout break overrides count their switch separately from their individual boundaries', async t => {
  const { storageDirectory, sessionId, signal, save, before: leaf } = await fixture(t);
  const editor = await createScoreOwnerEditor(leaf);
  const layout = { id: 'part', name: 'Part' };
  await editor.apply([{ type: 'set-layout', layout }], leaf.revision);
  const inherited = await save(editor.snapshot());
  await editor.apply([{ type: 'set-layout', layout: { ...layout, breaks: [] } }], editor.snapshot().revision);
  const empty = await save(editor.snapshot(), inherited.id);
  const boundary = { kind: 'break', partId: 'P1', measureIndex: 0 } as const;
  await editor.apply([{ type: 'set-layout', layout: { ...layout, breaks: [{ ...boundary, kind: 'system' }] } }], editor.snapshot().revision);
  const withBreak = await save(editor.snapshot(), empty.id);
  const input = { storageDirectory, sessionId, signal, scope: 'markings-tempo-layouts' as const };
  for (const [before, after, field] of [
    [inherited, empty, 'break-mode'], [empty, inherited, 'break-mode'], [empty, withBreak, 'break'], [withBreak, empty, 'break'],
  ] as const) {
    const page: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiff({ ...input, baseArtifactRef: before.id, artifactRef: after.id })));
    assert.ok(isScoreArtifactDiff(page) && page.scope === 'markings-tempo-layouts');
    assert.deepEqual(page.counts, { added: 0, removed: 0, modified: 1 });
    const [row] = page.rows;
    assert.ok(row?.category === 'layout' && row.field === field);
    if (row.field === 'break-mode') {
      assert.deepEqual([row.before.value, row.after.value], before === inherited ? ['inherited', 'custom'] : ['custom', 'inherited']);
    } else {
      const side = before === withBreak ? 'before' : 'after';
      assert.deepEqual(row[side].target.boundary, boundary);
      const location: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiffLocation({ storageDirectory, sessionId, signal,
        artifactRef: after.id, baseArtifactRef: before.id, side, target: row[side].target })));
      assert.ok(isScoreArtifactDiffLocation(location) && 'target' in location && 'position' in location && location.position.partId === 'P1');
    }
  }
});

test('dormant layout boundaries and spacing cross the wire without approximate jump targets', async t => {
  const h = await fixture(t);
  const source = createScoreDocument({ title: 'Position', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }],
    measures: 6, meter: { beats: 4, beatType: 4 } });
  const editor = await createScoreOwnerEditor(projectFromLeaf(source));
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await editor.apply([{ type: 'set-layout', layout: {
    id: 'desk', name: 'Desk', breaks: [{ kind: 'page', partId, measureIndex: 2 }],
    measureSpacing: [{ partId, measureIndex: 2, percent: 120 }],
    multiMeasureRests: { splitBefore: [{ partId, measureIndex: 2 }] },
  } }], 0);
  const visible = await h.save(editor.snapshot());
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] }], 1);
  const dormant = await h.save(editor.snapshot(), visible.id);
  const layout = editor.layouts[0]!.layout;
  await editor.apply([{ type: 'set-layout', layout: {
    ...layout, breaks: [{ ...layout.breaks![0]!, kind: 'system' }], multiMeasureRests: { splitBefore: [] },
    measureSpacing: [{ ...layout.measureSpacing![0]!, percent: 145 }],
  } }], 2);
  const changed = await h.save(editor.snapshot(), dormant.id);
  const request = { storageDirectory: h.storageDirectory, sessionId: h.sessionId, signal: h.signal, scope: 'markings-tempo-layouts' as const };
  assert.equal((await readScoreArtifactDiff({ ...request, artifactRef: dormant.id, baseArtifactRef: visible.id })).total, 0);
  const page: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiff({
    ...request, artifactRef: changed.id, baseArtifactRef: visible.id,
  })));
  assert.ok(isScoreArtifactDiff(page) && page.scope === 'markings-tempo-layouts');
  assert.deepEqual(page.rows.map(row => row.category === 'layout' && row.field), ['break', 'rest-split', 'measure-spacing']);
  for (const row of page.rows) {
    assert.ok(row.category === 'layout' && (row.field === 'break' || row.field === 'rest-split' || row.field === 'measure-spacing'));
    assert.ok('measure' in row.before.value);
    assert.equal(row.before.value.measure.measureIndex, 2);
    assert.ok('positionLabel' in row.after.value);
    assert.equal(row.after.target.boundary, undefined);
    if (row.field === 'measure-spacing') {
      assert.deepEqual([row.before.value.percent,row.after.value.percent],[120,145]);
      for (const percent of [74,301,140.5,null])
        assert.equal(isScoreNotationDiffRow({...row,before:{...row.before,value:{...row.before.value,percent}}}),false);
    }
    for (const side of ['before', 'after'] as const) {
      const target = row[side].target;
      const location: unknown = JSON.parse(JSON.stringify(await readScoreArtifactDiffLocation({
        ...request, artifactRef: changed.id, baseArtifactRef: visible.id, side, target,
      })));
      assert.ok(isScoreArtifactDiffLocation(location) && 'target' in location && !('comment' in location));
      assert.equal(location.position?.measureIndex, side === 'before' ? 2 : undefined);
      if (row.field === 'measure-spacing') assert.deepEqual(location.document.measureSpacing,
        side === 'before' ? [{partId,measureIndex:2,percent:120}] : undefined);
    }
    for (const after of [
      { ...row.after, value: { ...row.after.value, measure: row.before.value.measure } },
      { ...row.after, target: row.before.target },
    ]) assert.equal(isScoreNotationDiffRow({ ...row, after }), false);
  }
  await assert.rejects(readScoreArtifactDiffLocation({ ...request, artifactRef: dormant.id, baseArtifactRef: visible.id,
    side: 'after', target: { kind: 'layout', layoutId: 'desk', boundary: { kind: 'break', partId, measureIndex: 2 } },
  }), /location is unavailable/u);
});

test('resolution-only versions compare one review change and read the exact side with strict wire values',async t=>{
  const h=await fixture(t),editor=await createScoreOwnerEditor(h.before);
  const added=await editor.apply([{type:'add-review-comment',text:'Entry',target:[{kind:'point',position:{partId:'P1',staff:1,measureIndex:0,offset:'0'}}]}],h.before.revision);
  const id=added.createdCommentIds![0]!,left=await h.save(added.document,h.base.id);
  const resolved=await editor.apply([{type:'update-review-comment',commentId:id,resolution:'resolved'}],added.document.revision);
  const right=await h.save(resolved.document,left.id);
  const pair={storageDirectory:h.storageDirectory,sessionId:h.sessionId,signal:h.signal,artifactRef:right.id,baseArtifactRef:left.id};
  for(const scope of ['notated-notes','markings-tempo-layouts'] as const)assert.equal((await readScoreArtifactDiff({...pair,scope})).total,0);
  for(const reverse of [false,true]){
    const request=reverse?{...pair,artifactRef:left.id,baseArtifactRef:right.id}:pair;
    const diff=await readScoreArtifactDiff({...request,scope:'review-comments'}),row=diff.rows[0]!;
    assert.deepEqual(diff.counts,{added:0,removed:0,modified:1,unchanged:0});assert.equal(isScoreArtifactDiff(diff),true);
    assert.equal(row.kind,'modified');assert.deepEqual([row.before.resolution,row.after.resolution],reverse?['resolved','open']:['open','resolved']);
    for(const invalid of [undefined,null,'done']){
      const broken=JSON.parse(JSON.stringify(diff));broken.rows[0].before.resolution=invalid;assert.equal(isScoreArtifactDiff(broken),false);
    }
    for(const side of ['before','after'] as const){
      const location=await readScoreArtifactDiffLocation({...request,side,target:{kind:'review-comment',commentId:id}});
      assert.equal(location.comment.resolution,row[side].resolution);assert.equal(isScoreArtifactDiffLocation(location),true);
      assert.equal(location.document.reviewCommentViews?.[0]?.resolution,row[side].resolution);
      assert.equal(isScoreArtifactDiffLocation({...location,comment:{...location.comment,resolution:undefined}}),false);
    }
  }
});
