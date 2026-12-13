import { assertLayoutEditScope } from './layout-structure-scope.js';
import { layoutNoteSelected } from './layout-selection.js';
import { layoutEditAddresses, layoutEditFeedback } from './layout-selection-edits.js';
import { layoutSelectionValidator, migrateLayoutStaves, projectLayoutPartChoices, visitLayoutScope } from './layout-selection-state.js';
import { projectLayoutTime } from './layout-time.js';
import { hasOwnerMidiTracks, inspectOwnerMidiControls, midiControlImpact } from './midi-control-scope.js';
import { isMidiControlEdit, type ScoreMidiControlQuery, type ScoreMidiControlScope, type ScoreMidiControlInspection } from './midi-control-types.js';
import { applyMidiControlEdits } from './midi-controls.js';
import { recordingAdmissionSteps, type OwnerRecordingImpact, type RecordingAdmission } from './midi-export-mixed.js';
import { yieldPlayback } from './playback-steps.js';
import type { RecordingRouteImpact } from './source-sync.js';
import { reviewProjection, applyReviewComments, nativeReviewChanges, reviewAnchorIdentity } from './review-comments.js';
import { isReviewCommentEdit } from './types.js';
import type { InstrumentDefinitions } from './instrument-definition.js';
import { applyNativeScoreDocumentInfo, normalizeScoreDocumentInfoChanges, scoreDocumentInfoFields } from './document-info.js';
import { snapshotScoreDocument } from './snapshot.js';
import { inspectScoreStaffRole } from './staff-role.js';
import type { ScoreStaffRolePosition, ScoreStaffRoleScope, ScoreStaffRoleInspection } from './staff-role-types.js';
import { inspectScoreStaffTuning } from './staff-tuning-inspect.js';
import type { ScoreStaffTuningPosition, ScoreStaffTuningScope, ScoreStaffTuningInspection } from './staff-tuning-types.js';
import type { ScorePitchView } from './types.js';
import { layoutWordLookup, layoutWordView } from './layout-words.js';
import { FULL_SCORE_LAYOUT_ID, namedScoreLayout, readScoreLayout, printScoreLayout, editLayouts, layoutPartMeasures, pruneLayouts } from './layouts.js';
import { indexMusicXml } from './index.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';
import { measureTimeline } from './measure-timeline.js';
import { writtenPlaybackClock } from './project-written-window.js';
import { sectionNoteBeats,writtenNoteBeat } from './section-note-beats.js';
import { sectionMarkId, type ScoreSection } from './section-mark.js';
import { scoreSection } from './project-sections.js';
import { rational } from './rhythm-time.js';
import { scoreNotePlaybackView } from './note-velocity-view.js';
import { isDeepStrictEqual } from 'node:util';
import { cloneJsonValue } from '../model/json-clone.js';
import { throwIfAborted } from '../runtime/host.js';
import { parseScoreOwnerEdits, parseScoreInsertion } from './commands.js';
import { projectNotation } from './project-notation.js';
import { projectEditSource, type ProjectEditSource } from './project-edit-source.js';
import { projectedFeedback } from './project-edit-feedback.js';
import { projectDeclarationPosition, routeProjectEdits } from './project-edits.js';
import { inspectScoreClipboard } from './clipboard-inspect.js';
import type { ScorePasteCue } from './clipboard-cue.js';
import { prepareScoreClipboard, selectScoreClipboard } from './clipboard-fragment.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';
import { applyLeafScoreEdits, cutLeafScoreClipboard, pasteLeafScoreClipboard } from './leaf-transaction.js';
import { validateExtractedLayouts, scoreLayoutReads, scoreLayoutResolver, projectReviewReferences, arrangeScore, appendScoreSource, projectFromLeaf, type AppendScoreSourceOptions, editableScoreSource, scoreOwnerView, scoreLayoutContext, snapshotScoreOwner, type ScoreOwnerDocument, type ScoreProjectV3 } from './project.js';
import { isLayoutEdit, isArrangementEdit, isProjectTimelineEdit, ScoreError, PitchViewError, type ScoreDocument, type ScoreDocumentView, type ScoreEdit, type ScoreOwnerEdit, type ScoreEditFeedback, type ScoreEditResult, type ScorePasteTarget, type ScoreStructureEdit } from './types.js';

type SavePartEdit = (document: ScoreOwnerDocument, accept: () => void, feedback: Partial<ScoreEditFeedback>) => Promise<void>;

export type ScoreEditorWork = {
  instrumentDefinitions?: InstrumentDefinitions;
  signal?: AbortSignal;
  assertCurrent?: () => void;
  sourceId?: string;
  layoutId?: string;
  pitchView?: ScorePitchView;
  requireFullView?: true;
  revisionAccepted?(revision: number, sourceChanged: boolean): void;
  promotion?: AppendScoreSourceOptions;
  savePromotion?(project: ScoreProjectV3): Promise<void>;
  preparePartEdit?(added: ReadonlySet<string>): Promise<SavePartEdit | undefined>;
};

function assertWorkCurrent(work: ScoreEditorWork) {
  work.assertCurrent?.();
  throwIfAborted(work.signal);
}

function collectRouteImpact(impacts: OwnerRecordingImpact[], sourceId?: string) {
  return (impact: RecordingRouteImpact) => impacts.push(sourceId === undefined ? impact : {...impact, sourceId});
}

function comparable(document: ScoreDocument) {
  const { revision: _revision, reviewComments:_comments, ...content } = document;
  return content;
}

interface Editor<D extends ScoreOwnerDocument> {
  snapshot(): D;
  assertEditScope(commands:unknown,layoutId?:string):void;
  hasMidiTracks(sourceId?: string, layoutId?: string): boolean;
  inspectMidiControls(query: ScoreMidiControlQuery, scope?: ScoreMidiControlScope): ScoreMidiControlInspection;
  staffRoleAt(position:ScoreStaffRolePosition, scope?:ScoreStaffRoleScope):ScoreStaffRoleInspection;
  staffTuningAt(position:ScoreStaffTuningPosition, scope?:ScoreStaffTuningScope):ScoreStaffTuningInspection;
  documentView(sourceId?: string,pitchView?:ScorePitchView,layoutId?:string): ScoreDocumentView;
  readonly revision: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  apply(edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[], revision: number, work?: ScoreEditorWork): Promise<{ document: D } & ScoreEditFeedback>;
  apply(edits: readonly ScoreOwnerEdit[], revision: number, work?: ScoreEditorWork): Promise<{ document: D } & Partial<ScoreEditFeedback>>;
  undo(revision: number, work?: ScoreEditorWork): Promise<D>;
  redo(revision: number, work?: ScoreEditorWork): Promise<D>;
  prepareClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, sourceId?: string, layoutId?:string): ReturnType<typeof prepareScoreClipboard>;
  cutClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, work?: ScoreEditorWork, insertion?:import('./types.js').ScoreInsertion): Promise<{ document: D } & ScoreEditFeedback>;
  inspectClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, revision: number, scope?: {sourceId?: string; layoutId?: string}, cue?: ScorePasteCue): ReturnType<typeof inspectScoreClipboard>;
  pasteClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, revision: number, work?: ScoreEditorWork & { layoutId?: string }, cue?: ScorePasteCue): Promise<{ document: D } & ScoreEditFeedback>;
}

export type ScoreEditor = Editor<ScoreDocument>;
/** A leaf editor exposes only transactions that keep its document a leaf score. */
export async function createScoreEditor(initial: ScoreDocument, work: ScoreEditorWork = {}): Promise<ScoreEditor> {
  const editor = await createScoreOwnerEditor(initial, work);
  const apply = editor.apply;
  editor.apply = (async (edits: readonly ScoreOwnerEdit[], revision: number, input?: ScoreEditorWork) => {
    if (edits.some(isArrangementEdit)) throw new ScoreError('invalid-edit','Choose a score project to arrange occurrences.');
    return apply(edits,revision,input);
  }) as typeof apply;
  return editor as ScoreEditor;
}

/** Content and history move together only after the complete view has been prepared. */
export async function createScoreOwnerEditor(initial: ScoreOwnerDocument, work: ScoreEditorWork = {}) {
  assertWorkCurrent(work);
  let score = snapshotScoreOwner(initial);
  const prepare = (owner: ScoreOwnerDocument, candidateWork:ScoreEditorWork) => {
    if (owner.version===3) {
      try { return projectNotation(owner); }
      catch (error) {
        if (!(error instanceof PitchViewError) || candidateWork.requireFullView) throw error;
        return {...projectNotation(owner,'native-pitch'),pitchError:error};
      }
    }
    let anchors:Record<string,string> | undefined;
    return {view:scoreOwnerView(owner),sectionAnchors() {
      if (anchors) return anchors;
      anchors={};
      const index=indexMusicXml(parseMusicXml(owner.xml)), clock=measureTimeline(index);
      try {
        for (const [id,at] of sectionNoteBeats(writtenPlaybackClock(index,clock))) {
          if (!at.equals(writtenNoteBeat(clock,index.notes.get(id)!))) anchors[id]=at.toFraction();
        }
      } catch (reason) { if (!(reason instanceof ScoreError)) throw reason; }
      return anchors;
    }};
  };
  let prepared = await Promise.resolve(prepare(score,work));
  assertWorkCurrent(work);
  type HistoryEntry = { document: ScoreOwnerDocument; localOnly?: true };
  const history: HistoryEntry[] = [], future: HistoryEntry[] = [];
  const snapshot = () => cloneJsonValue(score);
  let publishing = false;
  let choices:ReturnType<typeof projectLayoutPartChoices>|undefined;
  function current(revision: number) {
    if (publishing || !Number.isSafeInteger(revision) || revision !== score.revision) throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
  }
  function nextRevision(): number {
    if (score.revision === Number.MAX_SAFE_INTEGER) throw new ScoreError('revision-conflict', 'The score revision limit has been reached.');
    return score.revision + 1;
  }
  function leaf(sourceId?: string): ScoreDocument {
    return editableScoreSource(score, sourceId);
  }
  function editLayout(work:Pick<ScoreEditorWork,'sourceId'|'layoutId'>) {
    if (work.layoutId===undefined) return;
    if (work.sourceId!==undefined) throw new ScoreError('invalid-edit','Choose a score source or a score layout.');
    const layout=namedScoreLayout(score.layouts,work.layoutId);
    return layout.id===FULL_SCORE_LAYOUT_ID ? undefined : layout;
  }
  function assertEditScope(commands:unknown,layoutId?:string) {
    if (layoutId !== undefined && layoutId !== FULL_SCORE_LAYOUT_ID)
      assertLayoutEditScope(parseScoreOwnerEdits(commands), namedScoreLayout(score.layouts, layoutId));
  }
  function addresses(work:ScoreEditorWork) {
    const layout=editLayout(work);
    if (!layout) return;
    const {view,project}=scoreLayoutContext(score,work.layoutId,work.pitchView);
    const owner=score.version===3 ? project!.view.xml : score.xml;
    return {...layoutEditAddresses(layout,view.xml,owner,project),pitchView:view.pitchView};

  }
  function pasteAddress(work:ScoreEditorWork,target:ScorePasteTarget,lanes:readonly ClipboardLaneMapping[]|undefined) {
    const address=addresses(work);
    if (address) {
      target=address.position(target);
      lanes=lanes?.map(lane=>({...lane,to:address.position(lane.to)}));
    }
    function checkCue(result:ReturnType<typeof inspectScoreClipboard>) {
      if (result.cue && work.layoutId && !layoutNoteSelected(namedScoreLayout(score.layouts,work.layoutId),target.partId,target.staff,result.cue.voice))
        throw new ScoreError('invalid-edit','Choose a visible staff and voice in this layout.');
      return result;
    }
    return {target,lanes,checkCue};
  }
  function feedbackInView<T extends Partial<ScoreEditFeedback>>(result:T,work:ScoreEditorWork,owner:ScoreOwnerDocument) {
    const layout=work.layoutId && owner.layouts?.find(l=>l.id===work.layoutId);
    if (!layout || layout.id===FULL_SCORE_LAYOUT_ID) return result;
    return layoutEditFeedback(result,layout,scoreLayoutContext(owner,layout.id,work.pitchView).view.xml);
  }
  function notationView(sourceId?:string,pitchView?:ScorePitchView,layoutId?:string) {
    if (layoutId!==undefined) {
      if (sourceId!==undefined) throw new ScoreError('invalid-edit','Choose a score source or a score layout.');
      const {project,view:{layout,page:_page,...view}}=scoreLayoutContext(score,layoutId,pitchView);
      const words=layoutId===FULL_SCORE_LAYOUT_ID ? undefined : layoutWordView(view.xml,layout.hiddenWords??[],
        layoutWordLookup(project ?? (()=>indexMusicXml(parseMusicXml(leaf().xml,true)))),project);
      return {...view,...(words?{layoutWords:words}:{})};
    }
    if (sourceId!==undefined && score.version!==3) throw new ScoreError('invalid-edit','Choose a score source to edit.');
    if (sourceId===undefined && 'pitchError' in prepared) {
      if (!pitchView) throw prepared.pitchError;
      return scoreOwnerView(score,undefined,pitchView);
    }
    if (sourceId===undefined && (!pitchView || pitchView===prepared.view.pitchView)) return prepared.view;
    return scoreOwnerView(score,sourceId,pitchView);
  }
  const playbackSources: NonNullable<Parameters<typeof scoreNotePlaybackView>[4]> = new WeakMap();
  const playbackViews = new Map<string, ReturnType<typeof scoreNotePlaybackView>>();
  function viewPlayback(view: ScoreDocumentView, sourceId?: string, layoutId?: string) {
    const key = JSON.stringify([sourceId, layoutId, view.pitchView]);
    if (!playbackViews.has(key)) {
      const project = !sourceId && 'sourceNode' in prepared ? prepared : undefined;
      const values = scoreNotePlaybackView(score, sourceId, project, function* () {
        const root = parseMusicXml(view.xml, true).documentElement!;
        for (const part of childElements(root, 'part')) {
          const partId = part.getAttribute('id')!;
          for (const measure of childElements(part, 'measure')) for (const note of childElements(measure, 'note'))
            yield {id:note.getAttribute('id')!, partId, soundTie:!!child(note, 'tie')};
        }
      }, playbackSources);
      playbackViews.set(key, values);
    }
    return playbackViews.get(key)!;
  }
  function documentView(sourceId?:string,pitchView?:ScorePitchView,layoutId?:string):ScoreDocumentView {
    const notation=notationView(sourceId,pitchView,layoutId);
    const full = sourceId === undefined && layoutId === undefined
      ? score.layouts?.find(layout => layout.id === FULL_SCORE_LAYOUT_ID) : undefined;
    const spacing = full?.measureSpacing?.length
      ? printScoreLayout(readScoreLayout(full,scoreLayoutResolver(score,'sourceNode' in prepared ? prepared : undefined))).measureSpacing : undefined;
    const view={...notation,...(full?.frontMatter && {frontMatter:full.frontMatter}),
      ...(full?.pageOverrides && {pageOverrides:full.pageOverrides}),
      ...(spacing?.length && {measureSpacing:spacing}),...viewPlayback(notation,sourceId,layoutId)};
    return cloneJsonValue(!score.reviewComments?.length ? view :
      {...view,reviewCommentViews:reviewProjection(score,view.xml,sourceId,!sourceId && 'resolve' in prepared?prepared:undefined,layoutId?namedScoreLayout(score.layouts,layoutId):undefined).list()});
  }
  function publish(candidate: ScoreOwnerDocument, view: ReturnType<typeof prepare>, work: ScoreEditorWork, localOnly?: true) {
    const previous = score;
    score = candidate;
    prepared = view;
    playbackViews.clear();
    choices=undefined;
    if (work.revisionAccepted) {
      const sourceContent=(owner:ScoreOwnerDocument)=>{
        if (owner.version===3) return owner.sources;
        const {layouts:_layouts,revision:_revision,reviewComments:_comments,...source}=owner;
        return source;
      };
      work.revisionAccepted(score.revision,!localOnly && !isDeepStrictEqual(sourceContent(previous),sourceContent(score)));
    }
  }
  async function commit<D extends ScoreOwnerDocument>(candidate: D, expectedRevision: number, work: ScoreEditorWork, options: {
    save?: (document: D, accept: () => void) => Promise<void>;
    inspect?: (view: ReturnType<typeof prepare>, owner:D) => void;
    localOnly?: true;
    impacts?: RecordingAdmission;
  } = {}) {
    candidate = { ...candidate, revision: nextRevision() };
    const candidateView = await Promise.resolve(prepare(candidate,work));
    if(candidate.version===3 && candidate.reviewComments && 'sourceNode' in candidateView && (score.version!==3||score.sources!==candidate.sources))
      Object.assign(candidate,projectReviewReferences(candidate,candidateView));
    const layoutContentChanged=candidate.layouts!==score.layouts || (candidate.version===3 &&
      (score.version!==3 || candidate.sources!==score.sources || candidate.occurrences!==score.occurrences ||
        candidate.timing!==score.timing || candidate.sections!==score.sections));
    if (candidate.version===3 && candidate.layouts && 'sourceNode' in candidateView) {
      const layouts=pruneLayouts(candidate.layouts,layoutPartMeasures(parseMusicXml(candidateView.view.xml,true).documentElement!),layoutWordLookup(candidateView),t=>candidateView.layoutResolver().partFor(t));
      if (score.version===3 && score.sources!==candidate.sources) {
        const validate=layoutSelectionValidator(candidate,candidateView);
        for (const layout of layouts) for (const selection of layout.partSelections??[]) validate(selection);
      }
      if (layouts.length) candidate.layouts=layouts;
      else delete candidate.layouts;
    }
    if (layoutContentChanged) validateExtractedLayouts(candidate);
    options.inspect?.(candidateView,candidate);
    if (options.impacts && ('controlAddresses' in options.impacts || options.impacts.length)) {
      assertWorkCurrent(work); current(expectedRevision);
      await yieldPlayback(recordingAdmissionSteps(score, candidate, options.impacts, work.signal), work.signal);
    }
    assertWorkCurrent(work); current(expectedRevision);
    const previous = score;
    function accept() {
      if (score === candidate) return;
      if (score !== previous) throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
      history.push({ document: previous, ...(options.localOnly ? { localOnly: true } : {}) });
      future.length = 0; publish(candidate, candidateView, work, options.localOnly);
    }
    if (options.save) {
      publishing = true;
      try { await options.save(candidate, accept); } finally { publishing = false; }
    }
    accept();
  }
  function musicCandidate(music:ScoreOwnerDocument,comments:ScoreOwnerDocument['reviewComments']) {
    if(!comments || music.reviewComments===comments)return music;
    if(music===score){
      const content=(items:ScoreOwnerDocument['reviewComments'])=>items?.map(c=>({id:c.id,text:c.text,resolution:c.resolution??'open',anchors:c.anchors.map(reviewAnchorIdentity)}));
      if(isDeepStrictEqual(content(score.reviewComments),content(comments)))return score;
    }
    return {...music,reviewComments:comments};
  }
  function reviewSourceChanges(trackStaffChanges = false) {
    const projection = prepared;
    if (score.version !== 3 || !score.reviewComments?.length || !('sourceNode' in projection)) return;
    let positions: ReturnType<typeof reviewProjection> | undefined;
    const comments = score.reviewComments.map(comment => ({ ...comment, anchors: comment.anchors.map(anchor => {
      if (anchor.kind === 'detached' || !(anchor.occurrenceId || anchor.kind === 'staff' && anchor.laneId)) return anchor;
      positions ??= reviewProjection(score, projection.view.xml, undefined, projection);
      return { ...anchor, last: positions.lastLocation(anchor) };
    }) }));
    const laneSources = trackStaffChanges ? new Map(score.occurrences.map(o => [o.laneId ?? o.id, o.sourceId])) : undefined;
    return nativeReviewChanges(comments, laneSources);
  }
  async function edit<Result extends ScoreEditResult>(old: ScoreDocument, result: Result, revision: number, work: ScoreEditorWork,
    options: {
      alwaysChanged?: true;
      localOnly?: true;
      save?: SavePartEdit;
      reviews?: ReturnType<typeof nativeReviewChanges>;
      layoutTime?: ReturnType<typeof projectLayoutTime>;
      impacts?: RecordingAdmission;
    } = {}) {
    const changed = options.alwaysChanged || !isDeepStrictEqual(comparable(old), comparable(result.document));
    let layouts=options.layoutTime?.layouts??score.layouts;
    if (score.version===3 && layouts && result.staffChanges?.length && 'sourceNode' in prepared) {
      const before=prepared, parts=[...layoutPartMeasures(parseMusicXml(before.view.xml,true).documentElement!).keys()];
      layouts=migrateLayoutStaves(layouts,result.staffChanges,parts,id=>{
        const node=before.sourceNode(id);
        return node?.sourceId===work.sourceId ? node?.localId : undefined;
      },target=>before.layoutResolver().partFor(target));
    }
    const music = changed ? score.version === 3 ? { ...score,...(layouts && {layouts}), sources: score.sources.map(source =>
      source.id === work.sourceId ? { ...source, document: result.document } : source) } : result.document : score;
    const candidate=musicCandidate(music,options.reviews?.comments??result.document.reviewComments);
    let projected=result;
    if (candidate!==score) {
      const { save } = options;
      await commit(candidate, revision, work, {
        inspect:(_view,owner)=>{projected=feedbackInView(result,work,owner);},
        ...(save && {save:(document,accept)=>save(document,accept,projected)}),
        ...(options.impacts && {impacts:options.impacts}),
        ...(options.localOnly && {localOnly:true}),
      });
    } else {
      await Promise.resolve(); assertWorkCurrent(work); current(revision);
      projected=feedbackInView(result,work,score);
    }
    const {document:_leaf,...feedback}=projected;
    return { ...feedback, document: snapshot() };
  }
  async function restore(from: HistoryEntry[], into: HistoryEntry[], revision: number, work: ScoreEditorWork) {
    assertWorkCurrent(work); current(revision);
    const restored = from.at(-1);
    if (restored === undefined) return snapshot();
    const candidate = { ...restored.document, revision: nextRevision() };
    const candidateView = await Promise.resolve(prepare(candidate,work));
    assertWorkCurrent(work); current(revision);
    from.pop(); into.push({ ...restored, document: score }); publish(candidate, candidateView, work, restored.localOnly);
    return snapshot();
  }
  function apply(edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[], revision: number, work?: ScoreEditorWork): Promise<{ document: ScoreOwnerDocument } & ScoreEditFeedback>;
  function apply(edits: readonly ScoreOwnerEdit[], revision: number, work?: ScoreEditorWork): Promise<{ document: ScoreOwnerDocument } & Partial<ScoreEditFeedback>>;
  async function apply(edits: readonly ScoreOwnerEdit[], revision: number, work: ScoreEditorWork = {}) {
    assertWorkCurrent(work); current(revision);
    const commands = Array.isArray(edits) && edits.length === 0 ? [] : parseScoreOwnerEdits(edits);
    const reviewEdits=commands.filter(isReviewCommentEdit);
    const layout=editLayout(work);
    assertLayoutEditScope(commands,layout);
    const controls = commands.filter(isMidiControlEdit);
    if (controls.length) {
      if (controls.length !== commands.length) throw new ScoreError('invalid-edit', 'Apply MIDI events in a separate transaction.');
      const source = leaf(work.sourceId);
      const { placedControls, ...result } = applyMidiControlEdits(source, controls);
      const impacts = { ...midiControlImpact(source, result.document), placedControls, ...(work.sourceId && { sourceId: work.sourceId }) };
      return edit(source, result, revision, work, { localOnly: true, impacts });
    }
    if(reviewEdits.length) {
      if(work.sourceId!==undefined)leaf(work.sourceId);
      if(reviewEdits.length!==commands.length) throw new ScoreError('invalid-edit','Apply review comments in a separate transaction.');
      let context:ReturnType<typeof reviewProjection>|undefined;
      const {reviewComments,createdCommentIds}=applyReviewComments(score.reviewComments,reviewEdits,target=>{
        context??=reviewProjection(score,notationView(work.sourceId,work.pitchView,work.layoutId).xml,work.sourceId,
          !work.sourceId && 'resolve' in prepared?prepared:undefined,layout);
        return context.capture(target);
      });
      if(!isDeepStrictEqual(score.reviewComments??[],reviewComments)) {
        const {reviewComments:_old,...owner}=score;
        await commit({...owner,...(reviewComments.length?{reviewComments}:{})},revision,work);
      }
      return {document:snapshot(),...(createdCommentIds.length?{createdCommentIds}:{})};
    }
    const documentInfoEdits = commands.filter(edit => edit.type === 'set-document-info');
    if (documentInfoEdits.length) {
      if (commands.length !== 1) throw new ScoreError('invalid-edit', 'Apply score information in a separate edit.');
      const changes = normalizeScoreDocumentInfoChanges(documentInfoEdits[0]!.changes);
      const options = { localOnly: true } as const;
      if (score.version === 3 && work.sourceId === undefined) {
        const { title = score.title, ...fields } = changes;
        const documentInfo = scoreDocumentInfoFields({ ...score.documentInfo, ...fields });
        if (title !== score.title || !isDeepStrictEqual(documentInfo, score.documentInfo)) {
          const { documentInfo: _previous, ...base } = score;
          await commit({ ...base, title, ...(documentInfo ? { documentInfo } : {}) }, revision, work, options);
        }
      } else {
        const sourceDocument = leaf(work.sourceId);
        const xml = parseMusicXml(sourceDocument.xml, true);
        if (applyNativeScoreDocumentInfo(xml.documentElement!, changes)) {
          const document = snapshotScoreDocument({ ...sourceDocument, xml: serializeMusicXml(xml) });
          const candidate = score.version === 3 ? { ...score, sources: score.sources.map(source =>
            source.id === work.sourceId ? { ...source, document } : source) } : document;
          await commit(candidate, revision, work, options);
        }
      }
      return { document: snapshot() };
    }
    const layoutEdits=commands.filter(isLayoutEdit);
    if (layoutEdits.length) {
      if (work.sourceId!==undefined || work.layoutId!==undefined || commands.length!==layoutEdits.length) throw new ScoreError('invalid-edit','Edit layouts together in a separate score transaction.');
      const body=parseMusicXml(prepared.view.xml,true);
      const words=layoutWordLookup('sourceNode' in prepared ? prepared : ()=>indexMusicXml(body));
      const layouts=editLayouts(score.layouts,layoutEdits,body.documentElement!,words,scoreLayoutResolver(score,'sourceNode' in prepared?prepared:undefined),layoutSelectionValidator(score,'sourceNode' in prepared?prepared:undefined));
      if (!isDeepStrictEqual(layouts,score.layouts??[])) {
        const {layouts:_old,...owner}=score;
        const candidate={...owner,...(layouts.length?{layouts}:{})};
        await commit(candidate,revision,work);
      }
      return {document:snapshot()};
    }
    const arrangement = commands.filter(isArrangementEdit);
    if (arrangement.length) {
      const promotes = score.version !== 3 && arrangement.every(isProjectTimelineEdit) &&
        arrangement.some(e => e.type === 'add-section' || e.type === 'set-project-tempo' || e.type === 'set-project-meter');
      if (score.version !== 3 && !promotes || work.sourceId !== undefined || commands.length !== arrangement.length) throw new ScoreError('invalid-edit', 'Use the full-score view for a separate project edit.');
      const project = score.version === 3 ? score : projectFromLeaf(score,work.promotion);
      const candidate = await arrangeScore(project, arrangement,work.signal);
      if (!isDeepStrictEqual(project.timing,candidate.timing) || !isDeepStrictEqual(project.occurrences,candidate.occurrences) || !isDeepStrictEqual(project.sections,candidate.sections)) await commit(candidate, revision, work, promotes && work.savePromotion ? { save: work.savePromotion } : {});
      const last = arrangement.at(-1)!;
      const selected = last.type === 'add-section' ? candidate.sections?.at(-1)?.id : last.type === 'update-section' ? last.sectionId : undefined;
      const timingEvent=last.type==='set-project-meter' || last.type==='set-project-tempo'
        ? candidate.timing?.[last.type==='set-project-meter'?'meter':'tempo']?.find(e=>e.at===rational(last.at).toFraction()) : undefined;
      return { document: snapshot(), selection: [], ...(timingEvent ? {projectTimingSelection:timingEvent.id}:{}), ...(selected ? { annotationSelection:sectionMarkId(selected) } : {}) };
    }
    const operandMap=addresses(work);
    if (operandMap) work={...work,pitchView:operandMap.pitchView};
    const notation = commands.filter(edit => !isMidiControlEdit(edit) && !isReviewCommentEdit(edit) && edit.type !== 'set-document-info' && !isArrangementEdit(edit) && !isLayoutEdit(edit)).map(edit=>operandMap?operandMap.edit(edit):edit);
    const impacts: OwnerRecordingImpact[] = [];
    const reviews = reviewSourceChanges(notation.some(edit => edit.type === 'add-staff' || edit.type === 'delete-staff'));
    const layoutTime = score.version === 3 ? projectLayoutTime(score) : undefined;
    if (score.version === 3 && work.sourceId === undefined && 'resolve' in prepared) {
      if (!commands.length) return { document: snapshot(), selection: [] };
      const projected = notation.map(edit => {
        if (edit.type === 'flow-lyrics') throw new ScoreError('invalid-edit', 'Open a source score to enter lyrics.');
        return edit;
      });
      if (!work.pitchView && 'pitchError' in prepared) throw prepared.pitchError;
      const pitchView=work.pitchView??prepared.view.pitchView;
      const projection = prepared;
      const leaves = new Map<string, ProjectEditSource>();
      const documents = new Map(score.sources.map(source => [source.id, source.document]));
      const routed = routeProjectEdits(projection, projected, pitchView, sourceId => {
        let source = leaves.get(sourceId);
        if (!source) {
          source = projectEditSource(documents.get(sourceId)!, pitchView, () => projection.sourceNativeIndex(sourceId).index,reviews?.forSource(sourceId),layoutTime?.forSource(sourceId));
          leaves.set(sourceId, source);
        }
        return source;
      },layout);
      let changed = false;
      const sources = score.sources.map(source => {
        const leaf = leaves.get(source.id);
        if (!leaf) return source;
        const result = leaf.finish(collectRouteImpact(impacts, source.id));
        if (isDeepStrictEqual(source.document, result.document)) return source;
        changed = true;
        return { ...source, document: result.document };
      });
      let feedback:Partial<ScoreEditFeedback>;
      const candidate=musicCandidate(changed?{...score,sources,...(layoutTime && {layouts:layoutTime.layouts})}:score,reviews?.comments);
      if (candidate!==score) {
        await commit(candidate,revision,work,{ impacts, inspect(view,owner) {
          if ('resolve' in view) feedback=feedbackInView(projectedFeedback(view,routed,leaves),work,owner);
        } });
      } else {
        await Promise.resolve(); assertWorkCurrent(work); current(revision);
        feedback=feedbackInView(projectedFeedback(projection,routed,leaves),work,score);
      }
      return { ...feedback!, document: snapshot() };
    }
    const document = leaf(work.sourceId);
    const additions = notation.filter(edit => edit.type === 'add-part');
    const partIds = new Set(additions.map(edit => edit.partId));
    if (partIds.size) {
      const baseSource = score.version !== 3 || work.sourceId === score.sources[0]!.id;
      const checked = new Set<string>();
      for (const { document: owner } of [{ document: score }, ...history, ...future]) {
        // Promotion retains the original leaf in slot zero, including across undo and a fresh promotion.
        const source = owner.version === 3
          ? (baseSource ? owner.sources[0] : owner.sources.find(source => source.id === work.sourceId))?.document
          : baseSource ? owner : undefined;
        if (!source || checked.has(source.xml)) continue;
        checked.add(source.xml);
        const list = child(parseMusicXml(source.xml, true).documentElement!, 'part-list')!;
        if (childElements(list, 'score-part').some(part => partIds.has(part.getAttribute('id')!)))
          throw new ScoreError('invalid-edit', 'This part ID belongs to an existing or recoverable part. Choose a new part ID.');
      }
      if (partIds.size !== additions.length) throw new ScoreError('invalid-edit', 'Choose a distinct part ID for each new part.');
    }
    let save: SavePartEdit | undefined;
    if (work.preparePartEdit && partIds.size) {
      save = await work.preparePartEdit(partIds);
      assertWorkCurrent(work); current(revision);
    }
    const result = applyLeafScoreEdits(document, notation, work.pitchView, work.instrumentDefinitions,
      reviews?.forSource(work.sourceId), layoutTime?.forSource(work.sourceId), collectRouteImpact(impacts, work.sourceId));
    return edit(document, result, revision, work, {...(save && {save}), reviews, layoutTime, impacts});
  }
  return {
    snapshot, apply, leaf, assertEditScope,
    get revision() { return score.revision; },
    hasMidiTracks: (sourceId?: string, layoutId?: string) => hasOwnerMidiTracks(score, sourceId, layoutId),
    inspectMidiControls: (query: ScoreMidiControlQuery, scope?: ScoreMidiControlScope) => inspectOwnerMidiControls(score, query, scope),
    staffRoleAt:(position:ScoreStaffRolePosition,scope?:ScoreStaffRoleScope)=>inspectScoreStaffRole(score,position,scope),
    staffTuningAt:(position:ScoreStaffTuningPosition,scope?:ScoreStaffTuningScope)=>inspectScoreStaffTuning(score,position,scope),
    get layouts() { return scoreLayoutReads(score,'sourceNode' in prepared?prepared:undefined); },
    get layoutPartChoices() { return score.version===3 && 'sourceNode' in prepared ? cloneJsonValue(choices??=projectLayoutPartChoices(score,prepared)) : undefined; },
    get projectSources() {
      return 'sources' in prepared ? prepared.sources.map(source => ({ ...source })) : undefined;
    },
    get sectionAnchorBeats() { return prepared.sectionAnchors(); },
    get timingGlyphs() { return 'timingGlyphs' in prepared ? {...prepared.timingGlyphs} : undefined; },
    get timing() { return score.version === 3 && score.timing ? cloneJsonValue(score.timing) : undefined; },
    get sections() { return score.version === 3 ? score.sections?.map(s=>({...s})) : undefined; },
    get occurrences() {
      if (score.version !== 3 || !('joinNext' in prepared)) return;
      const { joinNext } = prepared;
      return score.occurrences.map(({ naturalEnds: _, continuityId: _origin, playbackIds: _ids, ...item }) => {
        const next = joinNext.get(item.id);
        return { ...item, at: item.at ?? '0', ...(next && { joinNext: next }) };
      });
    },
    get isProject() { return score.version === 3; },
    documentView,
    reviewSourceChanges,
    async refreshSource(document: ScoreDocument, sourceId: string | undefined, revision: number, save: (owner:ScoreOwnerDocument)=>Promise<void>, work: ScoreEditorWork, reviews?:ReturnType<typeof nativeReviewChanges>) {
      current(revision);
      const refreshed = cloneJsonValue(document);
      const candidate = score.version === 3 ? { ...score, ...(reviews?{reviewComments:reviews.comments}:{}), sources: score.sources.map(source =>
        source.id === sourceId ? {...source, document:refreshed} : source) } : refreshed;
      await commit(candidate,revision,work,{ save });
    },
    async importLocators(sections: ScoreSection[], revision: number, save: (project:ScoreProjectV3)=>Promise<void>, work: ScoreEditorWork) {
      assertWorkCurrent(work); current(revision);
      const project = score.version === 3 ? score : projectFromLeaf(score,work.promotion);
      const end = 'playbackEnd' in prepared ? prepared.playbackEnd : projectNotation(project).playbackEnd;
      const known = new Set(project.sections?.map(s=>s.id));
      const additions = sections.filter(s=>!known.has(s.id) && rational(s.at).compare(0)>=0 && rational(s.at).compare(end)<0).map(scoreSection);
      if (!additions.length) return false;
      await commit({...project,sections:[...project.sections ?? [],...additions]},revision,work,{ save });
      return true;
    },
    async append(document: ScoreDocument, revision: number, save: (candidate: ScoreProjectV3) => Promise<void>, work: ScoreEditorWork = {}, options?: AppendScoreSourceOptions) {
      assertWorkCurrent(work); current(revision);
      await commit(appendScoreSource(score, document, options), revision, work, { save });
    },
    get canUndo() { return history.length > 0; },
    get canRedo() { return future.length > 0; },
    passageSourceSelections(noteIds: readonly string[], anchorNoteId: string, revision: number, layoutId?:string) {
      current(revision);
      if (!('resolve' in prepared) || !noteIds.length || noteIds.length > 4096 || !noteIds.includes(anchorNoteId)) throw new ScoreError('invalid-edit','Choose up to 4096 score events.');
      const layout=layoutId?namedScoreLayout(score.layouts,layoutId):undefined;
      const address=layoutId?addresses({layoutId}):undefined;
      const visits=new Map<string,{ids:string[];sourceId:string}>();
      const groups = new Map<string, { ids: Set<string>; anchor?: string }>();
      for (const id of noteIds) {
        const node = prepared.sourceNode(id);
        if (!node || !prepared.sourceNativeIndex(node.sourceId).index.notes.has(node.localId)) throw new ScoreError('invalid-edit','Select source notes in the score.');
        if (address) {
          address.identity(id);
          const visit=visits.get(node.occurrenceId)??{ids:[],sourceId:node.sourceId};
          visit.ids.push(node.localId);visits.set(node.occurrenceId,visit);
        }
        let group = groups.get(node.sourceId);
        if (!group) { group = { ids: new Set() }; groups.set(node.sourceId, group); }
        group.ids.add(node.localId);
        if (id === anchorNoteId) group.anchor = node.localId;
      }
      for (const [occurrence,visit] of visits)
        selectScoreClipboard(leaf(visit.sourceId),visit.ids,visit.ids[0]!,visitLayoutScope(layout!,prepared,occurrence,visit.sourceId));
      return [...groups].map(([sourceId, group]) => ({ sourceId, noteIds: [...group.ids], anchorNoteId: group.anchor ?? [...group.ids][0]! }));
    },
    prepareClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, sourceId?: string, layoutId?:string) {
      current(revision); const scope=addresses({...(sourceId && {sourceId}),...(layoutId && {layoutId})});
      if (scope) [anchorNoteId,...noteIds].forEach(scope.identity);
      return prepareScoreClipboard(leaf(sourceId), noteIds, anchorNoteId,layoutId?namedScoreLayout(score.layouts,layoutId):undefined);
    },
    inspectClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, revision: number,
      scope: {sourceId?: string; layoutId?: string} = {}, cue?: ScorePasteCue) {
      current(revision);
      const mapped=pasteAddress(scope,target,lanes);
      target=mapped.target; lanes=mapped.lanes;
      if (cue !== undefined && score.version === 3 && scope.sourceId === undefined && 'resolve' in prepared) {
        if ('sharedAt' in target) throw new ScoreError('invalid-edit', 'Choose an existing score measure.');
        const project = scope.layoutId ? scoreLayoutContext(score, scope.layoutId).project! : prepared;
        let sourceId: string | undefined;
        const position = projectDeclarationPosition(target, project.measures, (id, occurrence) => {
          const part = project.resolve(id, occurrence);
          if (!occurrence || part.occurrenceId !== occurrence || project.displayId(occurrence, part.localId) !== id)
            throw new ScoreError('invalid-edit', 'Choose a position within the visible source measure.');
          sourceId = part.sourceId;
          return part.localId;
        });
        const result = mapped.checkCue(inspectScoreClipboard(leaf(sourceId), text, position, lanes, cue));
        return { ...result, cue: { ...result.cue!, source: { sourceId: sourceId!, position } } };
      }
      return mapped.checkCue(inspectScoreClipboard(leaf(scope.sourceId), text, target, lanes, cue, editLayout(scope)));
    },
    async pasteClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, revision: number, work: ScoreEditorWork & { layoutId?: string } = {}, cue?: ScorePasteCue) {
      assertWorkCurrent(work); current(revision);
      const document = leaf(work.sourceId);
      const mapped=pasteAddress(work,target,lanes);
      target=mapped.target; lanes=mapped.lanes;
      if (cue && work.layoutId) mapped.checkCue(inspectScoreClipboard(document,text,target,lanes,cue));
      const reviews = reviewSourceChanges(), layoutTime=score.version===3 ? projectLayoutTime(score):undefined;
      const impacts: OwnerRecordingImpact[] = [];
      const result = pasteLeafScoreClipboard(document, text, target, lanes, cue, reviews?.forSource(work.sourceId),
        layoutTime?.forSource(work.sourceId), editLayout(work), collectRouteImpact(impacts, work.sourceId));
      return edit(document, result, revision, work, {alwaysChanged: true, reviews, layoutTime, impacts});
    },
    async cutClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, work: ScoreEditorWork = {}, insertion?:import('./types.js').ScoreInsertion) {
      assertWorkCurrent(work); current(revision);
      const document = leaf(work.sourceId);
      const address=addresses(work);
      if (address) [anchorNoteId,...noteIds].forEach(address.identity);
      const reviews = reviewSourceChanges(), layoutTime=score.version===3 ? projectLayoutTime(score):undefined;
      return edit(document, cutLeafScoreClipboard(document, noteIds, anchorNoteId, insertion===undefined?undefined:parseScoreInsertion(insertion),reviews?.forSource(work.sourceId),layoutTime?.forSource(work.sourceId),editLayout(work)), revision, work,{reviews,layoutTime});
    },
    undo: (revision: number, work: ScoreEditorWork = {}) => restore(history, future, revision, work),
    redo: (revision: number, work: ScoreEditorWork = {}) => restore(future, history, revision, work),
  };
}
