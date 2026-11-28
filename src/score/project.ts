import { admitReviewReferences,detachReviewComments, mergeSourceComments, reviewProjection, snapshotReviewComments } from './review-comments.js';
import { readScoreDocumentInfo, scoreDocumentInfoFields, snapshotProjectDocumentInfo } from './document-info.js';
import { routeProjectEdits } from './project-edits.js';
import { nativePitchView, projectPitchView } from './layout-pitch.js';
import { isStaffTuningReset } from './staff-tuning.js';
import { isScorePitchView, type ScorePitchView, type ScoreProjectionVersion } from './types.js';
import type { RestStyleBaseline } from './layout-rests.js';
import { indexMusicXml } from './index.js';
import { captureLayoutBaseline, restoreLayoutBaseline, restoreRestStyles } from './layout-interchange.js';
import {adoptProjectTiming} from './midi-export-mixed.js';
import {editProjectTiming,snapshotProjectTiming,relocateProjectMeter} from './project-timing.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { layoutWordLookup, layoutWordOrigin } from './layout-words.js';
import { FULL_SCORE_LAYOUT_ID, layoutPartMeasures, namedScoreLayout, snapshotLayouts } from './layouts.js';
import { LAYOUT_FIELD, layoutXml, printedLayoutBreaks, projectScoreLayout, takeScoreFields, writeScoreField, pruneEmptyScoreMetadata } from './layout-xml.js';
import type {ScoreDocumentInfo,ScoreLayout,ScoreProjectTiming} from './types.js';
import {navigationMarker} from './symbol-read.js';
import { isScoreSymbolElement } from './symbol-identity.js';
import { Buffer } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';
import { assertScoreXmlExportSize } from './export-contracts.js';
import type { Element } from '@xmldom/xmldom';
import { rational } from './rhythm-time.js';
import { clipNumberFraction } from './clip-time.js';
import { occurrencePlayback, type OccurrencePlayback } from './occurrence-playback.js';
import type { ScoreArrangementEdit } from './types.js';
import type { ScoreSection } from './section-mark.js';
import { scoreSection } from './project-sections.js';
import { projectNotation, projectVisiblePitch } from './project-notation.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { createStorageId, hasUniqueStorageIds, isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { importScoreDocument, scoreDocumentView } from './document.js';
import { scorePerformanceView } from './performance-groups.js';
import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentV2, type ScoreDocumentView, type ScoreEdit } from './types.js';
import { child, childElements, isDeclarationElement, parseMusicXml, SCORE_PROJECT_FIELD, SCORE_PERFORMANCE_FIELD, SCORE_NOTATION_FIELD, serializeMusicXml } from './xml.js';

export interface ScoreProjectSource {
  id: string;
  originalId?: string;
  document: ScoreDocumentV2;
}
export interface ScoreProjectOccurrence extends OccurrencePlayback {
  id: string;
  sourceId: string;
  at?: string;
  laneId?: string;
}
export interface ScoreProjectV3 {
  reviewComments?: import('./types.js').ReviewComment[];
  /** Standard MusicXML defaults inherited from the document that established the project. */
  layoutDefaultsSourceId?: string;
  layouts?: ScoreLayout[];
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

export function snapshotScoreOwner(value: unknown): ScoreOwnerDocument {
  return snapshotOwner(value, 2);
}

function snapshotOwner(value: unknown, version: ScoreProjectionVersion): ScoreOwnerDocument {
  if (!isPlainJsonObject(value) || value.version !== 3) return snapshotScoreDocument(value);
  if (value.format !== 'score-project' || typeof value.title !== 'string' || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 ||
      !Array.isArray(value.sources) || !value.sources.length || !Array.isArray(value.occurrences) || !value.occurrences.length) invalid();
  const sources = value.sources.map((source: unknown) => {
    if (!isPlainJsonObject(source) || !isSafeStorageId(source.id)) invalid();
    const document = snapshotScoreDocument(source.document);
    if (document.version !== 2) invalid();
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
    const bounds = occurrencePlayback(item.sourceStart, item.sourceEnd, item.playLength, item.repeatFrom, item.sourcePadding);
    return { ...bounds, id: item.id, sourceId: item.sourceId, ...(item.laneId ? { laneId: item.laneId } : {}), ...(at !== '0' ? { at } : {}) };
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
    const projection=projectNotation(project,'stable','native-pitch',undefined,version);
    const layouts=snapshotLayouts(value.layouts,layoutPartMeasures(parseMusicXml(projection.view.xml,true).documentElement!),layoutWordLookup(projection));
    if (layouts.length) project.layouts=layouts;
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
  const beat = rational(value);
  if (beat.compare(0) < 0) throw new ScoreError('invalid-edit', 'Choose a project beat at or after zero.');
  return beat.toFraction();
}

export async function arrangeScore(project: ScoreProjectV3, edits: readonly ScoreArrangementEdit[], signal?:AbortSignal): Promise<ScoreProjectV3> {
  const {timing:initialTiming,sections:initialSections,reviewComments:initialComments,...base}=project;
  let timing=initialTiming,reviewComments=initialComments;
  const occurrences = [...project.occurrences], sections = [...initialSections ?? []];
  function currentProject():ScoreProjectV3 {
    return {...base,occurrences,...(sections.length?{sections}:{}),...(timing?{timing}:{}),...(reviewComments?{reviewComments}:{})};
  }
  function reviewView(current:ScoreProjectV3) {
    try {
      const projection=projectNotation(current,'stable','native-pitch');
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
        timing={...timing,...await adoptProjectTiming(current,kind,projectNotation(current,'stable','native-pitch').playbackEnd,signal)};
      }
      timing=editProjectTiming(timing,edit);
    }
    else if (edit.type === 'add-section') sections.push(scoreSection({id:createStorageId('section'), at:edit.at, text:edit.text}));
    else if (edit.type === 'update-section' || edit.type === 'remove-section') {
      const index = sections.findIndex(s=>s.id === edit.sectionId);
      if (index < 0) throw new ScoreError('invalid-edit','Choose an existing project section.');
      if (edit.type === 'remove-section') sections.splice(index,1);
      else sections[index] = scoreSection({id:edit.sectionId, at:edit.at, text:edit.text});
    } else if (edit.type === 'place-occurrence') {
      projectSource(project, edit.sourceId);
      const at = occurrenceBeat(edit.at);
      if (edit.laneId && !occurrences.some(item => (item.laneId ?? item.id) === edit.laneId && item.sourceId === edit.sourceId)) throw new ScoreError('invalid-edit', 'Choose a staff belonging to this source.');
      const bounds = occurrencePlayback(edit.sourceStart, edit.sourceEnd, edit.playLength, edit.repeatFrom, edit.sourcePadding);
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
        const { sourceStart: _start, sourceEnd: _end, repeatFrom: _repeat, playLength: _length, sourcePadding: _padding, ...item } = occurrences[index]!;
        const bounds = edit.sourceStart === null && edit.sourceEnd === null ? {} : occurrencePlayback(edit.sourceStart, edit.sourceEnd, undefined, undefined, _padding);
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
function projectSourceContent(document:ScoreDocumentV2) {
  delete document.reviewComments;
  for (const layout of document.layouts ?? []) delete layout.hiddenWords;
  return document;
}
function makeProjectSource(document: ScoreDocument, id = createStorageId('source'), originalId?: string): ScoreProjectSource {
  return {id, document:projectSourceContent(scorePerformanceView(document)), ...(originalId ? {originalId} : {})};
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
    const projection=projectNotation(project,'stable','native-pitch');
    const lanePart=(id:string)=>projection.displayId(project.occurrences[0]!.id,id)!;
    const mapMeasure=<T extends {partId:string;measureIndex:number}>(mark:T) => {
      const partId=lanePart(mark.partId);
      const position=projection.measures.display(project.occurrences[0]!.id,partId,mark.measureIndex,'0');
      return position ? [{...mark,partId,measureIndex:position.measureIndex}] : [];
    };
    project.layouts=document.layouts.map(layout=>({...cloneJsonValue(layout),
      ...(layout.partIds?{partIds:layout.partIds.map(lanePart)}:{}),
      ...(layout.hiddenWords?{hiddenWords:layout.hiddenWords.map(ref=>({...ref,sourceId:source.id}))}:{}),
      ...(layout.breaks?{breaks:layout.breaks.flatMap(mapMeasure)}:{}),
      ...(layout.multiMeasureRests?{multiMeasureRests:{splitBefore:layout.multiMeasureRests.splitBefore.flatMap(mapMeasure)}}:{})}));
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
    return { ...current, ...mergeSourceComments(current.reviewComments,addition.reviewComments,added.id,shift), ...(timing && !shift.equals(0) ? {timing:{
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

/** Counts and part identities belong to the arrangement independently of its engraving mode. */
export function scoreOwnerStructure(owner:ScoreOwnerDocument) {
  const xml=owner.version===3?projectNotation(owner,'stable','native-pitch').view.xml:owner.xml;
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
  if (owner.version===3 && sourceId===undefined) return projectNotation(owner,'stable',false,pitchView).view;
  const leaf=owner.version===3?projectSource(owner,sourceId!).document:owner;
  const mode=scoreLayoutPitchView(leaf,undefined,pitchView);
  return {...scoreDocumentView(leaf), revision:owner.revision, ...(pitchView ? projectPitchView(leaf.xml,mode) : {pitchView:mode})};
}

/** Engrave the visible parts after the arrangement and print layout have established the target. */
export function scoreLayoutContext(owner:ScoreOwnerDocument,layoutId?:string,pitchView?:ScorePitchView,restBaseline?:RestStyleBaseline[],version:ScoreProjectionVersion = 2) {
  const project=owner.version===3?projectNotation(owner,'stable','native-pitch',undefined,version):undefined;
  const base=project?.view??scoreOwnerView(owner);
  const layout=projectScoreLayout(base,owner.layouts,layoutId,restBaseline,project ? id=>layoutWordOrigin(id,project) : undefined);
  const nativeFull=!project && layout.layout.id===FULL_SCORE_LAYOUT_ID;
  const requested=pitchView??(nativeFull?base.pitchView:undefined);
  const visible=projectVisiblePitch(layout.xml,project?.pitchContext,requested,version);
  return {project,view:{...layout,...visible}};
}

export function scoreLayoutView(owner:ScoreOwnerDocument,layoutId?:string,pitchView?:ScorePitchView) {
  return scoreLayoutContext(owner,layoutId,pitchView).view;
}

export function publishedScoreView(owner: ScoreOwnerDocument,sourceId?:string): ScoreDocumentView {
  const layout=sourceId===undefined?scoreLayoutContext(owner):undefined;
  const view=layout?.view??scoreOwnerView(owner,sourceId);
  return {...scoreDocumentView(view),...(owner.reviewComments?{reviewCommentViews:reviewProjection(owner,view.xml,sourceId,layout?.project).list()}:{})};
}

const maxUnpackedProjectBytes = 128 * 1024 * 1024;

function portableData(value: ScoreOwnerDocument,pitchView:ScorePitchView): string {
  const json = Buffer.from(JSON.stringify({...value,pitchView,projectionVersion: 2}));
  if (json.length > maxUnpackedProjectBytes) throw new ScoreError('unsupported-musicxml', 'The score project exceeds the portable MusicXML data limit.');
  return 'gzip-base64:' + gzipSync(json).toString('base64');
}
function readPortableData(raw: string) {
  const json = raw.startsWith('gzip-base64:') ? gunzipSync(Buffer.from(raw.slice('gzip-base64:'.length), 'base64'), { maxOutputLength: maxUnpackedProjectBytes }).toString('utf8') : raw;
  const decoded:unknown=JSON.parse(json);
  if (!isPlainJsonObject(decoded) || decoded.pitchView!==undefined && !isScorePitchView(decoded.pitchView))
    throw new ScoreError('invalid-musicxml','Unknown portable score pitch view.');
  const {projectionVersion, ...owner} = decoded;
  if (projectionVersion !== undefined && (projectionVersion !== 1 && projectionVersion !== 2 || owner.pitchView === undefined))
    throw new ScoreError('invalid-musicxml','Unknown portable score projection.');
  const version: ScoreProjectionVersion = projectionVersion ?? 0;
  return {owner, version};
}

/** Part exports are stand-alone notation. Full exports retain their performance sources. */
export function exportScoreOwnerXml(owner: ScoreOwnerDocument, layoutId?:string, pitchView?:ScorePitchView): string {
  const layout=namedScoreLayout(owner.layouts,layoutId), full=layout.id===FULL_SCORE_LAYOUT_ID;
  const restBaseline:RestStyleBaseline[]=[];
  const view=scoreLayoutContext(owner,layout.id,pitchView,restBaseline).view;
  const transformed=full && owner.version!==3 && view.pitchView!==nativePitchView(parseMusicXml(owner.xml,true).documentElement!);
  const performance = owner.version !== 3 && full && (owner.version === 2 || owner.midi || owner.clipSource) ? scorePerformanceView(owner) : undefined;
  if (owner.version!==3 && !owner.layouts?.length && !performance && !transformed && !owner.reviewComments?.length) {
    assertScoreXmlExportSize(Buffer.byteLength(view.xml));
    return view.xml;
  }
  const document = parseMusicXml(view.xml,true), root = document.documentElement!;
  if (owner.version===3 && full) {
    const portable = { ...owner, sources: owner.sources.map(({ id, document }) => ({ id, document })) };
    writeScoreField(root, SCORE_PROJECT_FIELD, portableData(portable,view.pitchView));
  } else if (owner.layouts?.length || !full) {
    const {hiddenWords:_hiddenWords,...printedLayout}=view.layout;
    if (!full && printedLayout.breaks) printedLayout.breaks=printedLayoutBreaks(root);
    const layouts=full ? owner.layouts : [printedLayout];
    const baseline=full && owner.version!==3 ? captureLayoutBaseline(owner.xml,view.layout) : undefined;
    writeScoreField(root,LAYOUT_FIELD,JSON.stringify({layouts,...(baseline ? {baseline} : {}),...(restBaseline.length?{restBaseline}:{})}));
  }
  if (full && owner.version!==3 && (transformed || owner.reviewComments?.length) && !performance) writeScoreField(root, SCORE_NOTATION_FIELD, portableData(owner,view.pitchView));
  if (performance) writeScoreField(root, SCORE_PERFORMANCE_FIELD, portableData(performance,view.pitchView));
  const xml = serializeMusicXml(document);
  assertScoreXmlExportSize(Buffer.byteLength(xml));
  return xml;
}

export function importPortableScoreWithView(leaf:ScoreDocument) {
  const root=parseMusicXml(leaf.xml,true).documentElement!;
  const openingPitchView=nativePitchView(root);
  const warnings:string[]=[];
  const document=restorePortableScore(leaf,root,openingPitchView,warnings);
  return {document,openingPitchView,...(warnings.length?{warnings}:{})};
}

export function importPortableScore(leaf: ScoreDocument): ScoreOwnerDocument {
  return importPortableScoreWithView(leaf).document;
}

function restorePortableScore(leaf:ScoreDocument,root:Element,pitchView:ScorePitchView,warnings:string[]):ScoreOwnerDocument {
  const layoutFields=takeScoreFields(root,LAYOUT_FIELD), fields=takeScoreFields(root,SCORE_PROJECT_FIELD), performanceFields=takeScoreFields(root,SCORE_PERFORMANCE_FIELD);
  const notationFields=takeScoreFields(root,SCORE_NOTATION_FIELD);
  if (!layoutFields.length && !fields.length && !performanceFields.length && !notationFields.length) return leaf;
  const standard = serializeMusicXml(root.ownerDocument!), visible = importScoreDocument(standard);
  if (layoutFields.length===1) {
    try {
      const metadata:unknown=JSON.parse(layoutFields[0]!);
      if (!isPlainJsonObject(metadata)) throw Error('Invalid layout metadata.');
      const layouts=snapshotLayouts(metadata.layouts,layoutPartMeasures(root),layoutWordLookup(()=>indexMusicXml(root.ownerDocument!)));
      if (metadata.restBaseline!==undefined) {
        const layout=layouts.find(item=>item.id===FULL_SCORE_LAYOUT_ID) ?? (layouts.length===1?layouts[0]:undefined);
        if (layout?.multiMeasureRests) {
          try {
            const candidate=restoreRestStyles(standard,metadata.restBaseline);
            const projected=layoutXml(candidate,{id:FULL_SCORE_LAYOUT_ID,name:layout.name,multiMeasureRests:layout.multiMeasureRests});
            if (!notationTree(standard).isEqualNode(notationTree(projected))) throw Error('Changed rest range.');
            visible.xml=candidate;
          } catch { delete layout.multiMeasureRests; }
        }
      }
      if (metadata.baseline!==undefined) {
        const full=layouts.find(layout=>layout.id===FULL_SCORE_LAYOUT_ID);
        if (!full) throw Error('Missing full-score layout.');
        let restored:string|undefined;
        try {
          const candidate=restoreLayoutBaseline(visible.xml,full,metadata.baseline);
          const {multiMeasureRests: _rests,...pageLayout}=full;
          if (notationTree(visible.xml).isEqualNode(notationTree(layoutXml(candidate,pageLayout)))) restored=candidate;
        } catch { /* A standard editor may remove generated layout elements. */ }
        if (restored!==undefined) visible.xml=restored;
        else {
          // An external notation editor changed the published page or print settings.
          delete full.page;
          delete full.breaks;
        }
      }
      if (layouts.length) visible.layouts=layouts;
    } catch { /* External notation stays readable when application metadata is damaged. */ }
  }
  function readOwner(owner:Record<string,unknown>,version:ScoreProjectionVersion) {
    const {reviewComments,...music}=owner;
    let review:ReturnType<typeof snapshotReviewComments>={};
    try { review=snapshotReviewComments(reviewComments); }
    catch { warnings.push('The embedded review comments could not be read.'); }
    return snapshotOwner({...music,...review},version);
  }
  function retainText(owner:ScoreOwnerDocument) {
    const reviewComments=detachReviewComments(owner.reviewComments);
    return reviewComments ? {...visible,reviewComments} : visible;
  }
  if (notationFields.length || performanceFields.length) {
    if (notationFields.length + performanceFields.length !== 1 || fields.length) return visible;
    try {
      const {owner, version} = readPortableData((notationFields[0] ?? performanceFields[0])!);
      const source = readOwner(owner,version);
      if(source.version===3) return visible;
      if (notationFields.length ? source.version !== 1 || source.midi || source.clipSource : source.version !== 2) return visible;
      if(owner.pitchView===undefined||owner.pitchView===pitchView){
        try {
          const expected = scoreLayoutContext(source, undefined, pitchView, undefined, version).view;
          if (notationTree(standard).isEqualNode(notationTree(expected.xml))) return {...source, revision: 0};
        }catch { /* The verified owner text survives an unrepresentable external body. */ }
      }
      return retainText(source);
    } catch { /* Keep external notation when its embedded source cannot reproduce it. */ }
    return visible;
  }
  if (fields.length !== 1) return visible;
  const raw=fields[0]!;
  let project: ScoreProjectV3, version: ScoreProjectionVersion, legacyPitchBody:boolean;
  const missingMarkerIds = new Map<string,Set<string>>();
  try {
    const envelope = readPortableData(raw), decoded = envelope.owner;
    version = envelope.version;
    const admitted = readOwner(decoded, version);
    if (admitted.version !== 3) return visible;
    if(decoded.pitchView!==undefined && decoded.pitchView!==pitchView)return retainText(admitted);
    legacyPitchBody=version === 0 && decoded.pitchView===undefined;
    if (version === 0) for (const [i,source] of admitted.sources.entries()) {
      // Snapshot admission has validated the original source shape. Keep evidence of absent IDs before normalization.
      const original=(decoded as unknown as ScoreProjectV3).sources[i]!.document.xml;
      if (original===source.document.xml) continue;
      const markers = (xml:string) => editableMarkers(parseMusicXml(xml,true).documentElement!);
      const raw=markers(original), canonical=markers(source.document.xml);
      const missing=new Set(raw.flatMap((mark,index)=>mark.hasAttribute('id') ? [] : [canonical[index]?.getAttribute('id')]).filter((id):id is string=>!!id));
      if (missing.size) missingMarkerIds.set(source.id,missing);
    }
    project = { ...admitted, revision: 0, sources: admitted.sources.map(({ id, document }) => ({ id, document })) };
  } catch { return visible; }
  try { const restored=reconcilePortableBody(visible, project, standard, missingMarkerIds,pitchView,legacyPitchBody,version); return restored.version===3?restored:retainText(project); }
  catch { return retainText(project); }
}

function editableMarkers(root: Element): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter(node => isScoreSymbolElement(node) || isDeclarationElement(node) || node.localName === 'tuplet' && !node.namespaceURI && node.getAttribute('type') === 'start');
}

function reconcilePortableBody(visible: ScoreDocument, project: ScoreProjectV3, standard: string, missingMarkerIds: ReadonlyMap<string,ReadonlySet<string>>,pitchView:ScorePitchView,legacyPitchBody:boolean, version: ScoreProjectionVersion): ScoreOwnerDocument {
  const body = notationTree(standard);
  const rendered=(projection:ReturnType<typeof projectNotation>)=>notationTree(layoutXml(projection.view.xml,namedScoreLayout(project.layouts)));
  function matches(projection: ReturnType<typeof projectNotation>, expected = rendered(projection)) {
    if (body.isEqualNode(expected)) return true;
    if (projection.view.generatedSymbolIds?.length) {
      const generated = new Set(projection.view.generatedSymbolIds);
      const normalized = expected.cloneNode(true) as Element;
      const actualNodes = [body, ...Array.from(body.getElementsByTagName('*'))];
      const expectedNodes = [normalized, ...Array.from(normalized.getElementsByTagName('*'))];
      // Earlier project bodies omitted IDs on symbols created by structural projection.
      for (const [i, node] of expectedNodes.entries()) {
        const actual = actualNodes[i];
        if (generated.has(node.getAttribute('id')!) && actual?.nodeName === node.nodeName &&
          actual.namespaceURI === node.namespaceURI && !actual.hasAttribute('id')) node.removeAttribute('id');
      }
      if (body.isEqualNode(normalized)) return true;
    }
    if (version >= 1) return false;
    // Older renderers left unfolded visual directions without source navigation metadata.
    for(const id of projection.writtenNavigationIds) {
      const actual=body.ownerDocument!.getElementById(id), expectedLeaf=expected.ownerDocument!.getElementById(id);
      const marker=expectedLeaf && navigationMarker(expectedLeaf);
      if (marker && (!actual || !navigationMarker(actual))) marker.parentNode!.removeChild(marker);
    }
    if (missingMarkerIds.size) for (const mark of editableMarkers(expected)) {
      const id=mark.getAttribute('id'); if (!id) continue;
      const origin=projection.sourceNode(id);
      if (origin && missingMarkerIds.get(origin.sourceId)?.has(origin.localId)) mark.removeAttribute('id');
    }
    return body.isEqualNode(expected);
  }
  let idStyle: 'stable' | 'legacy' = 'stable';
  const partIds = (root: Element) => childElements(root, 'part').map(part => part.getAttribute('id'));
  function historicalMatch() {
    const historical=projectNotation(project,idStyle,'historical-pitch',undefined,version);
    if (matches(historical)) return true;
    return project.occurrences.every(item=>!item.at && !item.laneId && item.sourceStart===undefined) && matches(projectNotation(project,idStyle,true,undefined,version));
  }
  if (legacyPitchBody) {
    if (historicalMatch()) return project;
    if (project.occurrences.some(o=>o.id.includes('-'))) {
      idStyle='legacy';
      if (historicalMatch()) return project;
      idStyle='stable';
    }
  }
  const modern=()=>{
    const projection=projectNotation(project,idStyle,'native-pitch',undefined,version);
    const scoped=layoutXml(projection.view.xml,namedScoreLayout(project.layouts));
    return {projection,expected:notationTree(projectVisiblePitch(scoped,projection.pitchContext,pitchView,version).xml)};
  };
  let {projection:projected,expected}=modern();
  if (version === 0 && JSON.stringify(partIds(body))!==JSON.stringify(partIds(expected)) && project.occurrences.some(o=>o.id.includes('-'))) {
    idStyle='legacy';
    ({projection:projected,expected}=modern());
  }
  if (matches(projected,expected)) return project;
  try {
    const baseline=indexMusicXml(expected.ownerDocument!).notes;
    const changes: Extract<ScoreEdit,{type:'set-pitch'}>[]=[];
    for (const note of indexMusicXml(body.ownerDocument!).view.notes) {
      const prior=baseline.get(note.id)?.view.pitch;
      if (note.pitch && prior && !pitchesEqual(prior,note.pitch))
        changes.push({type:'set-pitch',noteId:note.id,pitch:note.pitch});
    }
    if (!changes.length) return visible;
    const routed=routeProjectEdits(projected,changes,pitchView);
    for (const source of project.sources) {
      const operations=routed.get(source.id);
      if (operations) source.document = replayPortablePitches(source.document, operations.map(op => op.edit), pitchView, version);
    }
    const revised=modern();
    if (matches(revised.projection,revised.expected) || legacyPitchBody && historicalMatch()) return project;
  } catch { /* Keep the complete visible score if the source cannot express the external edit. */ }
  return visible;
}


/** Older TAB pitch edits derived fret from the raw string. Only the temporary replay uses that context. */
function replayPortablePitches(source: ScoreDocumentV2, edits: ScoreEdit[], pitchView: ScorePitchView, version: ScoreProjectionVersion) {
  const apply = (document: ScoreDocumentV2) => scorePerformanceView(applyLeafScoreEdits(document, edits, pitchView).document);
  if (version >= 1) return apply(source);
  const original = parseMusicXml(source.xml, true);
  const details = (root: Element) => childElements(root, 'part').flatMap(part => childElements(part, 'measure')
    .flatMap(measure => childElements(measure, 'attributes').flatMap(attrs => childElements(attrs, 'staff-details'))));
  const restored = new Map<number, Element>();
  for (const [i, declaration] of details(original.documentElement!).entries()) {
    const removed = [...childElements(declaration, 'capo'), ...Array.from(declaration.childNodes).filter(isStaffTuningReset)];
    if (!removed.length) continue;
    restored.set(i, declaration.cloneNode(true) as Element);
    for (const field of removed) declaration.removeChild(field);
  }
  if (!restored.size) return apply(source);
  const edited = apply({...source, xml: serializeMusicXml(original)});
  const document = parseMusicXml(edited.xml, true), declarations = details(document.documentElement!);
  for (const [i, authored] of restored) {
    const target = declarations[i]!;
    target.parentNode!.replaceChild(document.importNode(authored, true), target);
  }
  return {...edited, xml: serializeMusicXml(document)};
}

/** XML indentation between elements is independent of the words and lyrics they contain. */
function notationTree(xml: string): Element {
  const root = parseMusicXml(xml,true).documentElement!;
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
