import { layoutSelectionValidator } from './layout-selection-state.js';
import { lazyLayoutResolver, nativeLayoutResolver } from './layout-position.js';
import { measureTimeline } from './measure-timeline.js';
import { admitReviewReferences,detachReviewComments, mergeSourceComments, reviewProjection, snapshotReviewComments } from './review-comments.js';
import { readScoreDocumentInfo, scoreDocumentInfoFields, snapshotProjectDocumentInfo } from './document-info.js';
import { routeProjectEdits } from './project-edits.js';
import { nativePitchView, projectPitchView } from './layout-pitch.js';
import { isScorePitchView, type ScorePitchView } from './types.js';
import type { RestStyleBaseline } from './layout-rests.js';
import { indexMusicXml } from './index.js';
import { scorePrintView } from './export-contracts.js';
import { captureLayoutBaseline, restoreLayoutBaseline, restoreRestStyles, standaloneLayout } from './layout-interchange.js';
import {adoptProjectTiming} from './midi-export-mixed.js';
import {editProjectTiming,snapshotProjectTiming,relocateProjectMeter} from './project-timing.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { layoutWordLookup, layoutWordOrigin } from './layout-words.js';
import { FULL_SCORE_LAYOUT_ID, namedScoreLayout, snapshotLayouts, readLayoutMetadata, validateLayoutPages, printScoreLayout, readScoreLayout, mapLayoutTargets } from './layouts.js';
import { LAYOUT_FIELD, layoutXml, printedLayoutBreaks, projectScoreLayout, takeScoreFields, writeScoreField, pruneEmptyScoreMetadata } from './layout-xml.js';
import type {ScoreDocumentInfo,StoredScoreLayout,ScoreProjectTiming} from './types.js';
import { Buffer } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';
import { assertScoreXmlExportSize } from './export-contracts.js';
import type { Element } from '@xmldom/xmldom';
import { rational } from './rhythm-time.js';
import { clipNumberFraction } from './clip-time.js';
import { occurrencePlayback, occurrenceVisits, projectBeat, type OccurrencePlayback } from './occurrence-playback.js';
import { isOccurrenceRangeEdit, type ScoreArrangementEdit } from './types.js';
import { occurrenceRangeEditor } from './arrange-range.js';
import type { ScoreSection } from './section-mark.js';
import { scoreSection } from './project-sections.js';
import { projectNotation, projectVisiblePitch } from './project-notation.js';
import { materializeScoreNotePlayback } from './note-playback-portable.js';
import { measureExcerptView, type MeasureExcerpt } from './measure-excerpt.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { createStorageId, hasUniqueStorageIds, isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { importScoreDocument, scoreDocumentView } from './document.js';
import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentView, type ScoreEdit } from './types.js';
import { child, childElements, parseMusicXml, SCORE_PROJECT_FIELD, SCORE_PERFORMANCE_FIELD, SCORE_NOTATION_FIELD, serializeMusicXml } from './xml.js';

export interface ScoreProjectSource {
  id: string;
  originalId?: string;
  document: ScoreDocument;
}
export interface ScoreProjectOccurrence extends OccurrencePlayback {
  /** Only pieces cut from the same placement sustain across a touching source boundary. */
  continuityId?: string;
  /** Existing published notes keep their placement identity when a join folds several visits into one loop. */
  playbackIds?: (string | null)[];
  id: string;
  sourceId: string;
  at?: string;
  laneId?: string;
}
export interface ScoreProjectV3 {
  reviewComments?: import('./types.js').ReviewComment[];
  /** Standard MusicXML defaults inherited from the document that established the project. */
  layoutDefaultsSourceId?: string;
  layouts?: StoredScoreLayout[];
  format: 'score-project';
  version: 3;
  revision: number;
  title: string;
  documentInfo?: ScoreDocumentInfo;
  sources: ScoreProjectSource[];
  occurrences: ScoreProjectOccurrence[];
  sections?: ScoreSection[];
  timing?: ScoreProjectTiming;
}
export type ScoreOwnerDocument = ScoreDocument | ScoreProjectV3;

function invalid(): never { throw new ScoreError('invalid-edit', 'The score project contains an invalid source or occurrence.'); }

function playbackIdsFor(value: unknown, item: ScoreProjectOccurrence) {
  if (value === undefined) return;
  if (!Array.isArray(value) || !value.length || value.length > 1024) invalid();
  const ids = new Set<string>();
  for (const id of value) {
    if (id === null) continue;
    if (typeof id !== 'string' || ids.has(id)) invalid();
    const [base, ordinal, extra] = id.split(':');
    if (!isSafeStorageId(base) || extra !== undefined ||
        (ordinal !== undefined && (!/^[1-9][0-9]*$/u.test(ordinal) || !Number.isSafeInteger(Number(ordinal))))) invalid();
    ids.add(id);
  }
  if (!ids.size || value.length !== [...occurrenceVisits([item])].length) invalid();
  return [...value] as (string | null)[];
}

export function snapshotScoreOwner(value: unknown): ScoreOwnerDocument {
  if (!isPlainJsonObject(value) || value.version !== 3) return snapshotScoreDocument(value);
  if (value.format !== 'score-project' || typeof value.title !== 'string' || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 ||
      !Array.isArray(value.sources) || !value.sources.length || !Array.isArray(value.occurrences) || !value.occurrences.length) invalid();
  const sources = value.sources.map((source: unknown) => {
    if (!isPlainJsonObject(source) || !isSafeStorageId(source.id)) invalid();
    const document = snapshotScoreDocument(source.document);
    if (source.originalId !== undefined && !isSafeStorageId(source.originalId)) invalid();
    return { id: source.id, document:projectSourceContent(document), ...(source.originalId ? { originalId: source.originalId } : {}) };
  });
  const ids = new Set(sources.map(source => source.id));
  const layoutDefaultsSourceId = value.layoutDefaultsSourceId;
  if (layoutDefaultsSourceId !== undefined && (typeof layoutDefaultsSourceId !== 'string' || !ids.has(layoutDefaultsSourceId))) invalid();
  const occurrences = value.occurrences.map((item: unknown) => {
    if (!isPlainJsonObject(item) || !isSafeStorageId(item.id) || !isSafeStorageId(item.sourceId) || !ids.has(item.sourceId)) invalid();
    if (item.laneId !== undefined && !isSafeStorageId(item.laneId)) invalid();
    const at = item.at === undefined ? '0' : occurrenceBeat(item.at);
    const bounds = occurrencePlayback(item.sourceStart, item.sourceEnd, item.playLength, item.repeatFrom, item.naturalEnds);
    if (item.continuityId !== undefined && !isSafeStorageId(item.continuityId)) invalid();
    const placement = { ...bounds, id: item.id, sourceId: item.sourceId,
      ...(item.continuityId && { continuityId: item.continuityId }),
      ...(item.laneId && { laneId: item.laneId }), ...(at !== '0' && { at }) };
    const playbackIds = playbackIdsFor(item.playbackIds, placement);
    return playbackIds ? { ...placement, playbackIds } : placement;
  });
  const lanes = new Map<string, string>();
  for (const occurrence of occurrences) {
    const lane = occurrence.laneId ?? occurrence.id;
    if (lanes.has(lane) && lanes.get(lane) !== occurrence.sourceId) invalid();
    lanes.set(lane, occurrence.sourceId);
  }
  if (!hasUniqueStorageIds(sources) || !hasUniqueStorageIds(occurrences)) invalid();
  if (value.sections !== undefined && !Array.isArray(value.sections)) invalid();
  const sections = value.sections?.map(scoreSection);
  if (sections && !hasUniqueStorageIds(sections)) invalid();
  const timing=snapshotProjectTiming(value.timing);
  const documentInfo = snapshotProjectDocumentInfo(value.documentInfo);
  const project:ScoreProjectV3 = { ...snapshotReviewComments(value.reviewComments), ...(documentInfo ? { documentInfo } : {}), ...(layoutDefaultsSourceId ? {layoutDefaultsSourceId} : {}), ...(timing?{timing}:{}), format: 'score-project', version: 3, revision: Number(value.revision), title: value.title, sources, occurrences, ...(sections?.length ? {sections} : {}) };
  Object.assign(project,projectReviewReferences(project));
  if (value.layouts !== undefined) {
    const projection=projectNotation(project,'native-pitch');
    const layouts=snapshotLayouts(value.layouts,parseMusicXml(projection.view.xml,true).documentElement!,layoutWordLookup(projection),t=>projection.layoutResolver().partFor(t),layoutSelectionValidator(project,projection));
    if (layouts.length) { project.layouts=layouts; validateExtractedLayouts(project,projection); }
  }
  return project;
}

export function projectReviewReferences(project:ScoreProjectV3, prepared?:ReturnType<typeof projectNotation>) {
  if(!project.reviewComments?.length)return {};
  const indices=new Map<string,ReturnType<typeof indexMusicXml>>();
  function native(sourceId?:string) {
    const source=project.sources.find(s=>s.id===sourceId);
    if(!source)return;
    if(prepared)return prepared.sourceNativeIndex(source.id).index;
    let index=indices.get(source.id);
    if(!index){index=indexMusicXml(parseMusicXml(source.document.xml,true));indices.set(source.id,index);}
    return index;
  }
  return admitReviewReferences(project.reviewComments,native,
    (id,sourceId)=>project.occurrences.some(o=>o.id===id&&o.sourceId===sourceId),
    (id,part)=>{const lane=project.occurrences.find(o=>(o.laneId??o.id)===id);return !!lane&&!!native(lane.sourceId)?.view.parts.some(p=>p.id===part);});
}

function occurrenceBeat(value: unknown): string {
  if (typeof value !== 'string') invalid();
  return projectBeat(value).toFraction();
}

export async function arrangeScore(project: ScoreProjectV3, edits: readonly ScoreArrangementEdit[], signal?:AbortSignal): Promise<ScoreProjectV3> {
  const {timing:initialTiming,sections:initialSections,reviewComments:initialComments,...base}=project;
  let timing=initialTiming,reviewComments=initialComments;
  const sections = [...initialSections ?? []];
  let occurrences = [...project.occurrences];
  let rangeEdit: ReturnType<typeof occurrenceRangeEditor> | undefined;
  function currentProject():ScoreProjectV3 {
    return {...base,occurrences,...(sections.length?{sections}:{}),...(timing?{timing}:{}),...(reviewComments?{reviewComments}:{})};
  }
  function reviewView(current:ScoreProjectV3) {
    try {
      const projection=projectNotation(current,'native-pitch');
      return reviewProjection(current,projection.view.xml,undefined,projection);
    }catch(error){
      // An arrangement batch may replace an overlapping placement in its next command.
      if(error instanceof ScoreError)return null;
      throw error;
    }
  }
  let lastProjected:ReturnType<typeof reviewView>|undefined;
  function currentReviewView() {
    const view=reviewView(currentProject());
    // The incoming revision is the last displayed arrangement before this batch.
    if(view)lastProjected=view;
    else if(lastProjected===undefined)lastProjected=reviewView(project);
    return lastProjected;
  }
  for (const edit of edits) {
    if (edit.type==='set-project-meter' || edit.type==='set-project-tempo' || edit.type==='remove-project-timing') {
      const kind=edit.type==='set-project-meter' ? 'meter' : edit.type==='set-project-tempo' ? 'tempo' : undefined;
      if (kind && !timing?.[kind]) {
        const current=currentProject();
        timing={...timing,...await adoptProjectTiming(current,kind,projectNotation(current,'native-pitch').playbackEnd,signal)};
      }
      timing=editProjectTiming(timing,edit);
    }
    else if (edit.type === 'add-section') sections.push(scoreSection({id:createStorageId('section'), at:edit.at, text:edit.text}));
    else if (edit.type === 'update-section' || edit.type === 'remove-section') {
      const index = sections.findIndex(s=>s.id === edit.sectionId);
      if (index < 0) throw new ScoreError('invalid-edit','Choose an existing project section.');
      if (edit.type === 'remove-section') sections.splice(index,1);
      else sections[index] = scoreSection({id:edit.sectionId, at:edit.at, text:edit.text});
    } else if (isOccurrenceRangeEdit(edit)) {
      rangeEdit ??= occurrenceRangeEditor(project);
      const result = rangeEdit(currentProject(), edit);
      occurrences = result.occurrences;
      reviewComments = result.reviewComments;
      if (result.layouts) base.layouts = result.layouts;
    } else if (edit.type === 'place-occurrence') {
      projectSource(project, edit.sourceId);
      const at = occurrenceBeat(edit.at);
      if (edit.laneId && !occurrences.some(item => (item.laneId ?? item.id) === edit.laneId && item.sourceId === edit.sourceId)) throw new ScoreError('invalid-edit', 'Choose a staff belonging to this source.');
      const original = edit.repeatOf && occurrences.find(item => item.id === edit.repeatOf && item.sourceId === edit.sourceId);
      if (edit.repeatOf && !original) throw new ScoreError('invalid-edit', 'Choose an occurrence in this score project.');
      const bounds = original
        ? occurrencePlayback(original.sourceStart, original.sourceEnd, original.playLength, original.repeatFrom, original.naturalEnds)
        : occurrencePlayback(edit.sourceStart, edit.sourceEnd, edit.playLength, edit.repeatFrom);
      occurrences.push({ ...bounds, id: createStorageId('occurrence'), sourceId: edit.sourceId, ...(edit.laneId ? { laneId: edit.laneId } : {}), ...(at !== '0' ? { at } : {}) });
    } else {
      const index = occurrences.findIndex(item => item.id === edit.occurrenceId);
      if (index < 0) throw new ScoreError('invalid-edit', 'Choose an occurrence in this score project.');
      const occurrence=occurrences[index]!, lane=occurrence.laneId??occurrence.id;
      if(reviewComments && (edit.type==='remove-occurrence'||edit.type==='set-occurrence-window')) {
        const retiresLane=edit.type==='remove-occurrence' && !occurrences.some(o=>o!==occurrence && (o.laneId??o.id)===lane);
        let view:ReturnType<typeof currentReviewView>|undefined;
        reviewComments=reviewComments.map(c=>({...c,anchors:c.anchors.map(a=>{
          if(a.kind==='detached' || a.occurrenceId!==occurrence.id && !(retiresLane&&a.kind==='staff'&&a.laneId===lane))return a;
          if(view===undefined)view=currentReviewView();
          const last=view?.lastLocation(a)??a.last;
          return edit.type==='remove-occurrence'?{kind:'detached' as const,last}:{...a,last};
        })}));
      }
      if (edit.type === 'remove-occurrence') occurrences.splice(index, 1);
      else if (edit.type === 'set-occurrence-window') {
        const { sourceStart: _start, sourceEnd: _end, repeatFrom: _repeat, playLength: _length, naturalEnds: _naturalEnds, continuityId: _continuity, playbackIds: _playbackIds, ...item } = occurrences[index]!;
        const bounds = edit.sourceStart === null && edit.sourceEnd === null ? {} : occurrencePlayback(edit.sourceStart, edit.sourceEnd);
        if (bounds.sourceStart !== _start || bounds.sourceEnd !== _end) occurrences[index] = { ...item, ...bounds };
      } else {
        const at = occurrenceBeat(edit.at), { at: _previous, ...item } = occurrences[index]!;
        occurrences[index] = { ...item, ...(at !== '0' ? { at } : {}) };
      }
    }
  }
  if (!occurrences.length) throw new ScoreError('invalid-edit', 'Keep at least one occurrence in the score project.');
  return currentProject();
}

export interface AppendScoreSourceOptions {
  currentSourceId?: string;
  originals?: { current?: string; addition?: string };
  placement?: { at: number; shift: number };
  playback?: { current?: OccurrencePlayback; addition?: OccurrencePlayback };
}

/** A project's source snapshot carries native music. Word visibility belongs to the project layouts. */
function projectSourceContent(document:ScoreDocument) {
  delete document.reviewComments;
  for (const layout of document.layouts ?? []) delete layout.hiddenWords;
  return document;
}
function makeProjectSource(document: ScoreDocument, id = createStorageId('source'), originalId?: string): ScoreProjectSource {
  return {id, document:projectSourceContent(cloneJsonValue(document)), ...(originalId ? {originalId} : {})};
}
export const initialSourceOccurrenceId = (sourceId: string) => 'occurrence_' + sourceId;
function makeOccurrence(item: ScoreProjectSource, beat = 0, window?: OccurrencePlayback): ScoreProjectOccurrence {
  return {...window, id:initialSourceOccurrenceId(item.id), sourceId:item.id, ...(beat ? {at:clipNumberFraction(beat).toFraction()} : {})};
}
export function projectFromLeaf(document: ScoreDocument, options: AppendScoreSourceOptions = {}): ScoreProjectV3 {
  const key = options.currentSourceId ?? (options.originals?.addition ? 'source_' + options.originals.addition + '_base' : undefined);
  const source = makeProjectSource(document,key,options.originals?.current);
  const parsed = parseMusicXml(document.xml);
  const { title, ...sourceInfo } = readScoreDocumentInfo(parsed.documentElement!);
  const documentInfo = scoreDocumentInfoFields(sourceInfo);
  const project:ScoreProjectV3 = { format:'score-project',version:3,revision:document.revision,title,
    ...mergeSourceComments(undefined,document.reviewComments,source.id),
    ...(documentInfo ? { documentInfo } : {}),
    ...(child(parsed.documentElement!,'defaults') ? {layoutDefaultsSourceId:source.id} : {}),
    sources:[source],occurrences:[makeOccurrence(source,options.placement?.shift,options.playback?.current)] };
  if (document.layouts?.length) {
    const projection=projectNotation(project,'native-pitch');
    const lanePart=(id:string)=>projection.displayId(project.occurrences[0]!.id,id)!;
    project.layouts=document.layouts.map(layout=>mapLayoutTargets({...cloneJsonValue(layout),
      ...(layout.partIds?{partIds:layout.partIds.map(lanePart)}:{}),
      ...(layout.partSelections && {partSelections:layout.partSelections.map(part=>({...part,partId:lanePart(part.partId)}))}),
      ...(layout.hiddenWords?{hiddenWords:layout.hiddenWords.map(ref=>({...ref,sourceId:source.id}))}:{})},
      ({partId,at,zero})=>({kind:'occurrence',occurrenceId:project.occurrences[0]!.id,partId,at,...(zero && {zero})})));
  }
  return project;
}
export function appendScoreSource(current: ScoreOwnerDocument, addition: ScoreDocument, options: AppendScoreSourceOptions = {}): ScoreProjectV3 {
  const {originals:originalIds,placement,playback} = options;
  const additionId=originalIds?.addition ? 'source_'+originalIds.addition+'_added' : undefined;
  const added = makeProjectSource(addition, current.version===3 && current.sources.some(s=>s.id===additionId)?undefined:additionId, originalIds?.addition);
  const placed = makeOccurrence(added, placement?.at, playback?.addition);
  if (current.version === 3) {
    const shift = clipNumberFraction(placement?.shift ?? 0);
    const existing = shift.equals(0) ? current.occurrences : current.occurrences.map(item => ({
      ...item, at: rational(item.at ?? '0').add(shift).toFraction()
    }));
    const timing=current.timing;
    const shifted=(at:string)=>rational(at).add(shift).toFraction();
    return { ...current,...(current.layouts && !shift.equals(0) && {layouts:current.layouts.map(layout=>mapLayoutTargets(layout,t=>t.kind==='lane-space'?{...t,at:shifted(t.at)}:t))}), ...mergeSourceComments(current.reviewComments,addition.reviewComments,added.id,shift), ...(timing && !shift.equals(0) ? {timing:{
      ...(timing.meter ? {meter:timing.meter.map(e=>relocateProjectMeter(e,shifted(e.at)))} : {}),
      ...(timing.tempo ? {tempo:timing.tempo.map(e=>({...e,at:shifted(e.at),...(e.ramp?{ramp:{...e.ramp,endAt:shifted(e.ramp.endAt)}}:{})}))} : {}),
    }} : {}), sources: [...current.sources, added], occurrences: [...existing, placed],
      ...(current.sections && !shift.equals(0) ? {sections:current.sections.map(s=>({...s,at:rational(s.at).add(shift).toFraction()}))} : {}) };
  }
  const project = projectFromLeaf(current,options);
  return { ...project, ...mergeSourceComments(project.reviewComments,addition.reviewComments,added.id), sources:[...project.sources,added], occurrences:[...project.occurrences,placed] };
}

export function projectSource(project: ScoreProjectV3, id: string): ScoreProjectSource {
  const source = project.sources.find(item => item.id === id);
  if (!source) invalid();
  return source;
}

export function editableScoreSource(owner: ScoreOwnerDocument, sourceId?: string): ScoreDocument {
  if (owner.version !== 3 && sourceId === undefined) return owner;
  if (owner.version === 3 && sourceId !== undefined) return projectSource(owner, sourceId).document;
  throw new ScoreError('invalid-edit', 'Choose a score source to edit.');
}

/** Counts and part identities belong to the arrangement independently of its engraving mode. */
export function scoreOwnerStructure(owner:ScoreOwnerDocument) {
  const xml=owner.version===3?projectNotation(owner,'native-pitch').view.xml:owner.xml;
  const {title,parts,notes}=indexMusicXml(parseMusicXml(xml,true)).view;
  return {title,parts,noteCount:notes.filter(n=>n.kind!=='rest').length};
}

/** Default representation belongs to the selected score or part layout. */
export function scoreLayoutPitchView(owner:ScoreOwnerDocument,layoutId?:string,pitchView?:ScorePitchView):ScorePitchView {
  if (pitchView) return pitchView;
  if (owner.version===3 || layoutId!==undefined && layoutId!==FULL_SCORE_LAYOUT_ID) return scoreLayoutView(owner,layoutId).pitchView;
  return nativePitchView(parseMusicXml(owner.xml,true).documentElement!);
}

export function scoreOwnerView(owner:ScoreOwnerDocument,sourceId?:string,pitchView?:ScorePitchView):ScoreDocumentView & {pitchView:ScorePitchView} {
  if (sourceId!==undefined && owner.version!==3) throw new ScoreError('invalid-edit','Choose a source in this score project.');
  if (owner.version===3 && sourceId===undefined) return projectNotation(owner,pitchView).view;
  const leaf=owner.version===3?projectSource(owner,sourceId!).document:owner;
  const mode=scoreLayoutPitchView(leaf,undefined,pitchView);
  return {...scoreDocumentView(leaf), revision:owner.revision, ...(pitchView ? projectPitchView(leaf.xml,mode) : {pitchView:mode})};
}

export function scoreLayoutResolver(owner:ScoreOwnerDocument,prepared?:ReturnType<typeof projectNotation>) {
  return lazyLayoutResolver(()=>owner.version===3 ? (prepared??projectNotation(owner,'native-pitch')).layoutResolver()
    : nativeLayoutResolver(measureTimeline(indexMusicXml(parseMusicXml(owner.xml,true)))));
}
export function scoreLayoutReads(owner:ScoreOwnerDocument,prepared?:ReturnType<typeof projectNotation>) {
  const resolver=scoreLayoutResolver(owner,prepared);
  return (owner.layouts??[]).map(layout=>readScoreLayout(layout,resolver));
}

/** Engrave the visible parts after the arrangement and print layout have established the target. */
export function scoreLayoutContext(owner:ScoreOwnerDocument,layoutId?:string,pitchView?:ScorePitchView,restBaseline?:RestStyleBaseline[],nativeProject?:ReturnType<typeof projectNotation>) {
  const project=owner.version===3 ? nativeProject??projectNotation(owner,'native-pitch') : undefined;
  const base=project?.view??scoreOwnerView(owner);
  const stored=namedScoreLayout(owner.layouts,layoutId);
  const printed=printScoreLayout(readScoreLayout(stored,scoreLayoutResolver(owner,project)));
  const layout=projectScoreLayout(base,[printed],layoutId,restBaseline,project ? id=>layoutWordOrigin(id,project) : undefined);
  const nativeFull=!project && layout.layout.id===FULL_SCORE_LAYOUT_ID;
  const requested=pitchView??(nativeFull?base.pitchView:undefined);
  const visible=projectVisiblePitch(layout.xml,project?.pitchContext,requested);
  return {project,view:{...layout,...visible}};
}

export function validateExtractedLayouts(owner:ScoreOwnerDocument,project?:ReturnType<typeof projectNotation>) {
  for (const layout of owner.layouts??[]) if (layout.partSelections) {
    if (owner.version===3) project??=projectNotation(owner,'native-pitch');
    scoreLayoutContext(owner,layout.id,undefined,undefined,project);
  }
}

export function scoreLayoutView(owner:ScoreOwnerDocument,layoutId?:string,pitchView?:ScorePitchView) {
  return scoreLayoutContext(owner,layoutId,pitchView).view;
}

export function publishedScoreView(owner: ScoreOwnerDocument,sourceId?:string): ScoreDocumentView {
  const layout=sourceId===undefined?scoreLayoutContext(owner):undefined;
  const view=layout?.view??scoreOwnerView(owner,sourceId);
  return {...scoreDocumentView(view),...scorePrintView(view),
    ...(owner.reviewComments?{reviewCommentViews:reviewProjection(owner,view.xml,sourceId,layout?.project).list()}:{})};
}

const maxUnpackedProjectBytes = 128 * 1024 * 1024;
const portableEncoding = 'gzip-base64:';
const portableProjectionVersion = 2;

function portableData(value: ScoreOwnerDocument,pitchView:ScorePitchView): string {
  const json = Buffer.from(JSON.stringify({...value,pitchView,projectionVersion: portableProjectionVersion}));
  if (json.length > maxUnpackedProjectBytes) throw new ScoreError('unsupported-musicxml', 'The score project exceeds the portable MusicXML data limit.');
  return portableEncoding + gzipSync(json).toString('base64');
}
function readPortableData(raw: string) {
  if (!raw.startsWith(portableEncoding)) throw new ScoreError('invalid-musicxml','Unknown portable score encoding.');
  const json = gunzipSync(Buffer.from(raw.slice(portableEncoding.length), 'base64'), { maxOutputLength: maxUnpackedProjectBytes }).toString('utf8');
  const decoded: unknown = JSON.parse(json);
  if (!isPlainJsonObject(decoded) || decoded.projectionVersion !== portableProjectionVersion || !isScorePitchView(decoded.pitchView))
    throw new ScoreError('invalid-musicxml','Unknown portable score projection.');
  const { projectionVersion: _version, pitchView, ...owner } = decoded;
  return { owner, pitchView };
}

function hasPortablePerformance(document: ScoreDocument) {
  return document.groups.length > 0 || !!document.controlTracks?.length || document.meterPlayback !== undefined || !!document.meterProjections?.length;
}

function portableScoreBody(owner:ScoreOwnerDocument, context:ReturnType<typeof scoreLayoutContext>, standalone=false) {
  const body = parseMusicXml(context.view.xml,true);
  materializeScoreNotePlayback(body,owner,standalone,undefined,context.project);
  return body;
}

export function exportScoreExcerptView(owner:ScoreOwnerDocument, excerpt:MeasureExcerpt, scope:{sourceId?:string;layoutId?:string;pitchView?:ScorePitchView}):ScoreDocumentView {
  const {sourceId,layoutId,pitchView}=scope;
  const context=sourceId===undefined?scoreLayoutContext(owner,layoutId,pitchView):undefined;
  const view=context?.view??scoreOwnerView(owner,sourceId,pitchView);
  const part=measureExcerptView(view.xml,excerpt,context?.view.layout);
  const body=parseMusicXml(part.xml,true);
  materializeScoreNotePlayback(body,owner,true,sourceId,context?.project);
  const xml=serializeMusicXml(body);
  assertScoreXmlExportSize(Buffer.byteLength(xml));
  return {format:view.format,version:view.version,revision:view.revision,pitchView:view.pitchView,...part,xml};
}

/** Part exports are stand-alone notation. Full exports retain their performance sources. */
export function exportScoreOwnerXml(owner: ScoreOwnerDocument, layoutId?:string, pitchView?:ScorePitchView): string {
  const layout=namedScoreLayout(owner.layouts,layoutId), full=layout.id===FULL_SCORE_LAYOUT_ID;
  const restBaseline:RestStyleBaseline[]=[];
  const context=scoreLayoutContext(owner,layout.id,pitchView,restBaseline), {view}=context;
  const transformed=full && owner.version!==3 && view.pitchView!==nativePitchView(parseMusicXml(owner.xml,true).documentElement!);
  const performance = owner.version !== 3 && full && hasPortablePerformance(owner);
  if (owner.version!==3 && !owner.layouts?.length && !performance && !transformed && !owner.reviewComments?.length) {
    assertScoreXmlExportSize(Buffer.byteLength(view.xml));
    return view.xml;
  }
  const document = portableScoreBody(owner,context,!full), root = document.documentElement!;
  if (owner.version===3 && full) {
    const portable = { ...owner, sources: owner.sources.map(({ id, document }) => ({ id, document })) };
    writeScoreField(root, SCORE_PROJECT_FIELD, portableData(portable,view.pitchView));
  } else if (owner.layouts?.length || !full) {
    const layouts=full ? owner.layouts : [standaloneLayout(root,view.layout)];
    const baseline=full && owner.version!==3 ? captureLayoutBaseline(owner.xml,view.layout) : undefined;
    writeScoreField(root,LAYOUT_FIELD,JSON.stringify({layouts,...(!full && {standalone:layout.id}),...(baseline ? {baseline} : {}),...(restBaseline.length?{restBaseline}:{})}));
  }
  if (full && owner.version!==3 && (transformed || owner.reviewComments?.length) && !performance) writeScoreField(root, SCORE_NOTATION_FIELD, portableData(owner,view.pitchView));
  if (performance) writeScoreField(root, SCORE_PERFORMANCE_FIELD, portableData(owner,view.pitchView));
  const xml = serializeMusicXml(document);
  assertScoreXmlExportSize(Buffer.byteLength(xml));
  return xml;
}

export function importPortableScoreWithView(leaf:ScoreDocument) {
  const root=parseMusicXml(leaf.xml,true).documentElement!;
  const openingPitchView=nativePitchView(root);
  const opening: { warnings: string[]; layoutId?: string } = { warnings: [] };
  const document = restorePortableScore(leaf, root, openingPitchView, opening);
  return { document, openingPitchView, ...(opening.layoutId && { openingLayoutId: opening.layoutId }),
    ...(opening.warnings.length && { warnings: opening.warnings }) };
}

export function importPortableScore(leaf: ScoreDocument): ScoreOwnerDocument {
  return importPortableScoreWithView(leaf).document;
}

function restorePortableScore(leaf:ScoreDocument,root:Element,pitchView:ScorePitchView,opening:{ warnings: string[]; layoutId?: string }):ScoreOwnerDocument {
  const { warnings } = opening;
  const layoutFields=takeScoreFields(root,LAYOUT_FIELD), fields=takeScoreFields(root,SCORE_PROJECT_FIELD), performanceFields=takeScoreFields(root,SCORE_PERFORMANCE_FIELD);
  const notationFields=takeScoreFields(root,SCORE_NOTATION_FIELD);
  if (!layoutFields.length && !fields.length && !performanceFields.length && !notationFields.length) return leaf;
  const standard = serializeMusicXml(root.ownerDocument!), visible = importScoreDocument(standard);
  if (layoutFields.length===1) {
    try {
      const metadata:unknown=JSON.parse(layoutFields[0]!);
      if (!isPlainJsonObject(metadata)) throw Error('Invalid layout metadata.');
      const resolver=scoreLayoutResolver(visible);
      const layouts=readLayoutMetadata(metadata.layouts,root,layoutWordLookup(()=>indexMusicXml(root.ownerDocument!)),undefined,layoutSelectionValidator(visible));
      const full=layouts.find(layout=>layout.id===FULL_SCORE_LAYOUT_ID);
      const standalone=metadata.standalone!==undefined && layouts.length===1 && layouts[0]!.id===metadata.standalone ? layouts[0]:undefined;
      const active=standalone??full;
      if (active?.multiMeasureRests) {
        try {
          const candidate=restoreRestStyles(standard,metadata.restBaseline??[]);
          const printed=printScoreLayout(readScoreLayout(active,resolver));
          const projected=layoutXml(candidate,{id:FULL_SCORE_LAYOUT_ID,name:active.name,multiMeasureRests:printed.multiMeasureRests!});
          if (!notationTree(standard).isEqualNode(notationTree(projected))) throw Error('Changed rest range.');
          visible.xml=candidate;
        } catch { delete active.multiMeasureRests; }
      }
      if (standalone) {
        const printed=printScoreLayout(readScoreLayout(standalone,resolver));
        if (printed.breaks && JSON.stringify(printed.breaks)!==JSON.stringify(printedLayoutBreaks(root))) delete standalone.breaks;
        if (printed.page && !notationTree(standard).isEqualNode(notationTree(layoutXml(standard,{id:FULL_SCORE_LAYOUT_ID,name:printed.name,page:printed.page})))) delete standalone.page;
      }
      if (metadata.baseline!==undefined) {
        if (!full) throw Error('Missing full-score layout.');
        let restored:string|undefined;
        try {
          const printed=printScoreLayout(readScoreLayout(full,resolver));
          const candidate=restoreLayoutBaseline(visible.xml,printed,metadata.baseline);
          const {multiMeasureRests: _rests,...pageLayout}=printed;
          if (notationTree(visible.xml).isEqualNode(notationTree(layoutXml(candidate,pageLayout)))) restored=candidate;
        } catch { /* A standard editor may remove generated layout elements. */ }
        if (restored!==undefined) visible.xml=restored;
        else {
          // An external notation editor changed the published page or print settings.
          delete full.page;
          delete full.breaks;
        }
      }
      if (layouts.length) {
        if (layouts.some(layout => layout.pageOverrides)) {
          const native = visible.xml === standard ? root : parseMusicXml(visible.xml,true).documentElement!;
          let omitted = false;
          validateLayoutPages(layouts,native,()=>{ omitted = true; });
          if (omitted) warnings.push('Some page settings could not fit the imported staff size. Those pages use the layout defaults.');
        }
        validateExtractedLayouts({...visible,layouts});
        visible.layouts=layouts;
        if (standalone && !fields.length && !performanceFields.length && !notationFields.length)
          opening.layoutId = standalone.id;
      }
    } catch { /* External notation stays readable when application metadata is damaged. */ }
  }
  function readOwner(owner:Record<string,unknown>) {
    const {reviewComments,...music}=owner;
    let review:ReturnType<typeof snapshotReviewComments>={};
    try { review=snapshotReviewComments(reviewComments); }
    catch { warnings.push('The embedded review comments could not be read.'); }
    return snapshotScoreOwner({...music,...review});
  }
  function retainText(owner:ScoreOwnerDocument) {
    const reviewComments=detachReviewComments(owner.reviewComments);
    return reviewComments ? {...visible,reviewComments} : visible;
  }
  if (notationFields.length || performanceFields.length) {
    if (notationFields.length + performanceFields.length !== 1 || fields.length) return visible;
    try {
      const { owner, pitchView: sourcePitchView } = readPortableData((notationFields[0] ?? performanceFields[0])!);
      const source = readOwner(owner);
      if (source.version === 3 || hasPortablePerformance(source) !== !!performanceFields.length) return visible;
      if (sourcePitchView === pitchView) {
        try {
          const expected = portableScoreBody(source,scoreLayoutContext(source,undefined,pitchView));
          if (notationTree(standard).isEqualNode(notationTree(expected.documentElement!))) return {...source, revision: 0};
        }catch { /* The verified owner text survives an unrepresentable external body. */ }
      }
      return retainText(source);
    } catch { /* Keep external notation when its embedded source cannot reproduce it. */ }
    return visible;
  }
  if (fields.length !== 1) return visible;
  let project: ScoreProjectV3;
  try {
    const { owner, pitchView: sourcePitchView } = readPortableData(fields[0]!);
    const admitted = readOwner(owner);
    if (admitted.version !== 3) return visible;
    if (sourcePitchView !== pitchView) return retainText(admitted);
    project = { ...admitted, revision: 0, sources: admitted.sources.map(({ id, document }) => ({ id, document })) };
  } catch { return visible; }
  try { return reconcilePortableBody(project, standard, pitchView) ?? retainText(project); }
  catch { return retainText(project); }
}

function reconcilePortableBody(project: ScoreProjectV3, standard: string, pitchView: ScorePitchView): ScoreProjectV3 | undefined {
  const body = notationTree(standard);
  const context = scoreLayoutContext(project, undefined, pitchView);
  const expected = notationTree(portableScoreBody(project,context).documentElement!);
  if (body.isEqualNode(expected)) return project;
  const baseline = indexMusicXml(expected.ownerDocument!).notes;
  const changes: Extract<ScoreEdit,{type:'set-pitch'}>[] = [];
  for (const note of indexMusicXml(body.ownerDocument!).view.notes) {
    const prior = baseline.get(note.id)?.view.pitch;
    if (note.pitch && prior && !pitchesEqual(prior,note.pitch))
      changes.push({type:'set-pitch',noteId:note.id,pitch:note.pitch});
  }
  if (!changes.length) return;
  const routed = routeProjectEdits(context.project!, changes, pitchView);
  for (const source of project.sources) {
    const operations = routed.get(source.id);
    if (operations) source.document = applyLeafScoreEdits(source.document, operations.map(op => op.edit), pitchView).document;
  }
  const revised = portableScoreBody(project,scoreLayoutContext(project,undefined,pitchView));
  if (body.isEqualNode(notationTree(revised.documentElement!))) return project;
}

/** XML indentation between elements is independent of the words and lyrics they contain. */
function notationTree(xml: string | Element): Element {
  const root = typeof xml === 'string' ? parseMusicXml(xml,true).documentElement! : xml;
  for (const parent of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    const children=childElements(parent);
    if (parent.namespaceURI || !children.some(node=>node.namespaceURI===parent.namespaceURI) ||
        Array.from(parent.childNodes).some(node=>node.nodeType===4 || node.nodeType===3 && node.nodeValue?.trim())) continue;
    let preserve=false;
    for (let ancestor:Element|null=parent;ancestor?.nodeType===1;ancestor=ancestor.parentNode as Element|null) {
      const space=ancestor.getAttribute('xml:space');
      if (space!==null) { preserve=space==='preserve'; break; }
    }
    if (preserve) continue;
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 3 && !node.nodeValue?.trim()) parent.removeChild(node);
    }
  }
  pruneEmptyScoreMetadata(root);
  return root;
}

function pitchesEqual(a:import('./types.js').WrittenPitch,b:import('./types.js').WrittenPitch) { return a.step===b.step && a.octave===b.octave && (a.alter??0)===(b.alter??0); }
