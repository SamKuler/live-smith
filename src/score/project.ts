import type { RestStyleBaseline } from './layout-rests.js';
import { indexMusicXml } from './index.js';
import { captureLayoutBaseline, restoreLayoutBaseline, restoreRestStyles } from './layout-interchange.js';
import {adoptProjectTiming} from './midi-export-mixed.js';
import {editProjectTiming,snapshotProjectTiming,relocateProjectMeter} from './project-timing.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { FULL_SCORE_LAYOUT_ID, layoutPartMeasures, namedScoreLayout, snapshotLayouts } from './layouts.js';
import { LAYOUT_FIELD, layoutXml, projectScoreLayout, takeScoreFields, writeScoreField, pruneEmptyScoreMetadata } from './layout-xml.js';
import type {ScoreLayout,ScoreProjectTiming} from './types.js';
import {navigationMarker} from './symbol-read.js';
import { isScoreSymbolElement } from './symbol-identity.js';
import { Buffer } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';
import { assertScoreXmlExportSize } from './export-contracts.js';
import type { Element } from '@xmldom/xmldom';
import { rational } from './rhythm-time.js';
import { clipNumberFraction } from './clip-time.js';
import { occurrencePlayback, occurrenceVisits, type OccurrencePlayback } from './occurrence-playback.js';
import type { ScoreArrangementEdit } from './types.js';
import type { ScoreSection } from './section-mark.js';
import { scoreSection } from './project-sections.js';
import { projectNotation } from './project-notation.js';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { createStorageId, hasUniqueStorageIds, isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { importScoreDocument, inspectScoreDocument, scoreDocumentView } from './document.js';
import { scorePerformanceView } from './performance-groups.js';
import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentV2, type ScoreDocumentView, type ScoreEdit } from './types.js';
import { child, childElements, isDeclarationElement, parseMusicXml, SCORE_PROJECT_FIELD, SCORE_PERFORMANCE_FIELD, serializeMusicXml } from './xml.js';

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
  /** Standard MusicXML defaults inherited from the document that established the project. */
  layoutDefaultsSourceId?: string;
  layouts?: ScoreLayout[];
  format: 'score-project';
  version: 3;
  revision: number;
  title: string;
  sources: ScoreProjectSource[];
  occurrences: ScoreProjectOccurrence[];
  sections?: ScoreSection[];
  timing?: ScoreProjectTiming;
}
export type ScoreOwnerDocument = ScoreDocument | ScoreProjectV3;

function invalid(): never { throw new ScoreError('invalid-edit', 'The score project contains an invalid source or occurrence.'); }

export function snapshotScoreOwner(value: unknown): ScoreOwnerDocument {
  if (!isPlainJsonObject(value) || value.version !== 3) return snapshotScoreDocument(value);
  if (value.format !== 'score-project' || typeof value.title !== 'string' || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 ||
      !Array.isArray(value.sources) || !value.sources.length || !Array.isArray(value.occurrences) || !value.occurrences.length) invalid();
  const sources = value.sources.map((source: unknown) => {
    if (!isPlainJsonObject(source) || !isSafeStorageId(source.id)) invalid();
    const document = snapshotScoreDocument(source.document);
    if (document.version !== 2) invalid();
    if (source.originalId !== undefined && !isSafeStorageId(source.originalId)) invalid();
    return { id: source.id, document, ...(source.originalId ? { originalId: source.originalId } : {}) };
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
  const project:ScoreProjectV3 = { ...(layoutDefaultsSourceId ? {layoutDefaultsSourceId} : {}), ...(timing?{timing}:{}), format: 'score-project', version: 3, revision: Number(value.revision), title: value.title, sources, occurrences, ...(sections?.length ? {sections} : {}) };
  if (value.layouts !== undefined) {
    const layouts=snapshotLayouts(value.layouts,layoutPartMeasures(parseMusicXml(projectNotation(project).view.xml,true).documentElement!));
    if (layouts.length) project.layouts=layouts;
  }
  return project;
}

function occurrenceBeat(value: unknown): string {
  if (typeof value !== 'string') invalid();
  const beat = rational(value);
  if (beat.compare(0) < 0) throw new ScoreError('invalid-edit', 'Choose a project beat at or after zero.');
  return beat.toFraction();
}

export async function arrangeScore(project: ScoreProjectV3, edits: readonly ScoreArrangementEdit[], signal?:AbortSignal): Promise<ScoreProjectV3> {
  let timing=project.timing;
  let occurrences = [...project.occurrences], sections = [...project.sections ?? []];
  for (const edit of edits) {
    if (edit.type==='set-project-meter' || edit.type==='set-project-tempo' || edit.type==='remove-project-timing') {
      const kind=edit.type==='set-project-meter' ? 'meter' : edit.type==='set-project-tempo' ? 'tempo' : undefined;
      if (kind && !timing?.[kind]) {
        const {timing:_previous,...base}=project;
        const current={...base,occurrences,sections,...(timing?{timing}:{})};
        timing={...timing,...await adoptProjectTiming(current,kind,projectNotation(current).playbackEnd,signal)};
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
  const { sections: _previous, timing:_oldTiming, ...owner } = project;
  return { ...owner, ...(timing?{timing}:{}), occurrences, ...(sections.length ? {sections} : {}) };
}

export interface AppendScoreSourceOptions {
  currentSourceId?: string;
  originals?: { current?: string; addition?: string };
  placement?: { at: number; shift: number };
  playback?: { current?: OccurrencePlayback; addition?: OccurrencePlayback };
}

function makeProjectSource(document: ScoreDocument, id = createStorageId('source'), originalId?: string): ScoreProjectSource {
  return {id, document:scorePerformanceView(document), ...(originalId ? {originalId} : {})};
}
function makeOccurrence(item: ScoreProjectSource, beat = 0, window?: OccurrencePlayback): ScoreProjectOccurrence {
  return {...window, id:'occurrence_' + item.id, sourceId:item.id, ...(beat ? {at:clipNumberFraction(beat).toFraction()} : {})};
}
export function projectFromLeaf(document: ScoreDocument, options: AppendScoreSourceOptions = {}): ScoreProjectV3 {
  const key = options.currentSourceId ?? (options.originals?.addition ? 'source_' + options.originals.addition + '_base' : undefined);
  const source = makeProjectSource(document,key,options.originals?.current);
  const parsed = parseMusicXml(document.xml);
  const project:ScoreProjectV3 = { format:'score-project',version:3,revision:document.revision,title:indexMusicXml(parsed).view.title,
    ...(child(parsed.documentElement!,'defaults') ? {layoutDefaultsSourceId:source.id} : {}),
    sources:[source],occurrences:[makeOccurrence(source,options.placement?.shift,options.playback?.current)] };
  if (document.layouts?.length) {
    const projection=projectNotation(project);
    const lanePart=(id:string)=>projection.displayId(project.occurrences[0]!.id,id)!;
    const mapMeasure=<T extends {partId:string;measureIndex:number}>(mark:T) => {
      const partId=lanePart(mark.partId);
      const position=projection.measures.display(project.occurrences[0]!.id,partId,mark.measureIndex,'0');
      return position ? [{...mark,partId,measureIndex:position.measureIndex}] : [];
    };
    project.layouts=document.layouts.map(layout=>({...cloneJsonValue(layout),
      ...(layout.partIds?{partIds:layout.partIds.map(lanePart)}:{}),
      ...(layout.breaks?{breaks:layout.breaks.flatMap(mapMeasure)}:{}),
      ...(layout.multiMeasureRests?{multiMeasureRests:{splitBefore:layout.multiMeasureRests.splitBefore.flatMap(mapMeasure)}}:{})}));
  }
  return project;
}
export function appendScoreSource(current: ScoreOwnerDocument, addition: ScoreDocument, options: AppendScoreSourceOptions = {}): ScoreProjectV3 {
  const {originals:originalIds,placement,playback} = options;
  const added = makeProjectSource(addition, originalIds?.addition ? 'source_' + originalIds.addition + '_added' : undefined, originalIds?.addition);
  const placed = makeOccurrence(added, placement?.at, playback?.addition);
  if (current.version === 3) {
    const shift = clipNumberFraction(placement?.shift ?? 0);
    const existing = shift.equals(0) ? current.occurrences : current.occurrences.map(item => ({
      ...item, at: rational(item.at ?? '0').add(shift).toFraction()
    }));
    const timing=current.timing;
    const shifted=(at:string)=>rational(at).add(shift).toFraction();
    return { ...current, ...(timing && !shift.equals(0) ? {timing:{
      ...(timing.meter ? {meter:timing.meter.map(e=>relocateProjectMeter(e,shifted(e.at)))} : {}),
      ...(timing.tempo ? {tempo:timing.tempo.map(e=>({...e,at:shifted(e.at),...(e.ramp?{ramp:{...e.ramp,endAt:shifted(e.ramp.endAt)}}:{})}))} : {}),
    }} : {}), sources: [...current.sources, added], occurrences: [...existing, placed],
      ...(current.sections && !shift.equals(0) ? {sections:current.sections.map(s=>({...s,at:rational(s.at).add(shift).toFraction()}))} : {}) };
  }
  const project = projectFromLeaf(current,options);
  return { ...project, sources:[...project.sources,added], occurrences:[...project.occurrences,placed] };
}

export function projectSource(project: ScoreProjectV3, id: string): ScoreProjectSource {
  const source = project.sources.find(item => item.id === id);
  if (!source) invalid();
  return source;
}

export function scoreOwnerView(owner: ScoreOwnerDocument, sourceId?: string): ScoreDocumentView {
  if (owner.version !== 3) return scoreDocumentView(owner);
  if (sourceId !== undefined) return { ...scoreDocumentView(projectSource(owner, sourceId).document), revision: owner.revision };
  return projectNotation(owner).view;
}

/** The page supplies form defaults. An absent layout.page preserves the geometry of the standard XML. */
export function scoreLayoutView(owner:ScoreOwnerDocument, layoutId?:string) {
  return projectScoreLayout(scoreOwnerView(owner),owner.layouts,layoutId);
}

export function publishedScoreView(owner: ScoreOwnerDocument): ScoreDocumentView {
  return scoreDocumentView(scoreLayoutView(owner));
}

const maxUnpackedProjectBytes = 128 * 1024 * 1024;

function portableData(value: ScoreOwnerDocument): string {
  const json = Buffer.from(JSON.stringify(value));
  if (json.length > maxUnpackedProjectBytes) throw new ScoreError('unsupported-musicxml', 'The score project exceeds the portable MusicXML data limit.');
  return 'gzip-base64:' + gzipSync(json).toString('base64');
}
function readPortableData(raw: string): unknown {
  const json = raw.startsWith('gzip-base64:') ? gunzipSync(Buffer.from(raw.slice('gzip-base64:'.length), 'base64'), { maxOutputLength: maxUnpackedProjectBytes }).toString('utf8') : raw;
  return JSON.parse(json);
}

/** Part exports are stand-alone notation. Full exports retain their performance sources. */
export function exportScoreOwnerXml(owner: ScoreOwnerDocument, layoutId?:string): string {
  const layout=namedScoreLayout(owner.layouts,layoutId), full=layout.id===FULL_SCORE_LAYOUT_ID;
  const restBaseline:RestStyleBaseline[]=[];
  const view={xml:layoutXml(scoreOwnerView(owner).xml,layout,restBaseline),layout};
  const performance = owner.version !== 3 && full && (owner.version === 2 || owner.midi || owner.clipSource) ? scorePerformanceView(owner) : undefined;
  if (owner.version!==3 && !owner.layouts?.length && !performance) {
    assertScoreXmlExportSize(Buffer.byteLength(view.xml));
    return view.xml;
  }
  const document = parseMusicXml(view.xml,true), root = document.documentElement!;
  if (owner.version===3 && full) {
    const portable = { ...owner, sources: owner.sources.map(({ id, document }) => ({ id, document })) };
    writeScoreField(root, SCORE_PROJECT_FIELD, portableData(portable));
  } else if (owner.layouts?.length || !full) {
    const layouts=full ? owner.layouts : [view.layout];
    const baseline=full && owner.version!==3 ? captureLayoutBaseline(owner.xml,view.layout) : undefined;
    writeScoreField(root,LAYOUT_FIELD,JSON.stringify({layouts,...(baseline ? {baseline} : {}),...(restBaseline.length?{restBaseline}:{})}));
  }
  if (performance) writeScoreField(root, SCORE_PERFORMANCE_FIELD, portableData(performance));
  const xml = serializeMusicXml(document);
  assertScoreXmlExportSize(Buffer.byteLength(xml));
  return xml;
}

export function importPortableScore(leaf: ScoreDocument): ScoreOwnerDocument {
  const root = parseMusicXml(leaf.xml,true).documentElement!;
  const layoutFields=takeScoreFields(root,LAYOUT_FIELD), fields=takeScoreFields(root,SCORE_PROJECT_FIELD), performanceFields=takeScoreFields(root,SCORE_PERFORMANCE_FIELD);
  if (!layoutFields.length && !fields.length && !performanceFields.length) return leaf;
  const standard = serializeMusicXml(root.ownerDocument!), visible = importScoreDocument(standard);
  if (layoutFields.length===1) {
    try {
      const metadata:unknown=JSON.parse(layoutFields[0]!);
      if (!isPlainJsonObject(metadata)) throw Error('Invalid layout metadata.');
      const layouts=snapshotLayouts(metadata.layouts,layoutPartMeasures(root));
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
  if (performanceFields.length) {
    if (performanceFields.length !== 1 || fields.length) return visible;
    try {
      const source = snapshotScoreDocument(readPortableData(performanceFields[0]!));
      if (source.version === 2 && notationTree(standard).isEqualNode(notationTree(layoutXml(source.xml, namedScoreLayout(source.layouts)))))
        return { ...source, revision: 0 };
    } catch { /* The visible notation remains usable when performance metadata is invalid. */ }
    return visible;
  }
  if (fields.length !== 1) return visible;
  const raw=fields[0]!;
  let project: ScoreProjectV3;
  const missingMarkerIds = new Map<string,Set<string>>();
  try {
    const decoded = readPortableData(raw), admitted = snapshotScoreOwner(decoded);
    if (admitted.version !== 3) return visible;
    for (const [i,source] of admitted.sources.entries()) {
      // Snapshot admission has validated the original source shape. Keep evidence of absent IDs before normalization.
      const original=(decoded as ScoreProjectV3).sources[i]!.document.xml;
      if (original===source.document.xml) continue;
      const markers = (xml:string) => editableMarkers(parseMusicXml(xml,true).documentElement!);
      const raw=markers(original), canonical=markers(source.document.xml);
      const missing=new Set(raw.flatMap((mark,index)=>mark.hasAttribute('id') ? [] : [canonical[index]?.getAttribute('id')]).filter((id):id is string=>!!id));
      if (missing.size) missingMarkerIds.set(source.id,missing);
    }
    project = { ...admitted, revision: 0, sources: admitted.sources.map(({ id, document }) => ({ id, document })) };
  } catch { return visible; }
  try { return reconcilePortableBody(visible, project, standard, missingMarkerIds); }
  catch { return visible; }
}

function editableMarkers(root: Element): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter(node => isScoreSymbolElement(node) || isDeclarationElement(node) || node.localName === 'tuplet' && !node.namespaceURI && node.getAttribute('type') === 'start');
}

function reconcilePortableBody(visible: ScoreDocument, project: ScoreProjectV3, standard: string, missingMarkerIds: ReadonlyMap<string,ReadonlySet<string>>): ScoreOwnerDocument {
  const body = notationTree(standard);
  const rendered=(projection:ReturnType<typeof projectNotation>)=>notationTree(layoutXml(projection.view.xml,namedScoreLayout(project.layouts)));
  function matches(projection: ReturnType<typeof projectNotation>, expected = rendered(projection)) {
    if (body.isEqualNode(expected)) return true;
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
  let projected = projectNotation(project);
  let expected = rendered(projected);
  const partIds = (root: Element) => childElements(root, 'part').map(part => part.getAttribute('id'));
  if (JSON.stringify(partIds(body)) !== JSON.stringify(partIds(expected)) && project.occurrences.some(item => item.id.includes('-'))) {
    idStyle = 'legacy';
    projected = projectNotation(project, idStyle);
    expected = rendered(projected);
  }
  if (matches(projected, expected)) return project;
  const matchesLegacyBody = () => project.occurrences.every(item => !item.at && !item.laneId && item.sourceStart === undefined) && matches(projectNotation(project,idStyle,true));
  if (matchesLegacyBody()) return project;
  const actual = new Map(inspectScoreDocument(visible).notes.map(note => [note.id, note]));
  try {
    for (const source of project.sources) {
      const edits = new Map<string, ScoreEdit>();
      for (const occurrence of occurrenceVisits(project.occurrences.filter(item => item.sourceId === source.id))) {
        for (const note of inspectScoreDocument(source.document).notes) {
          const changed = actual.get(projected.displayId(occurrence.id, note.id)!);
          if (note.pitch && changed?.pitch && JSON.stringify(note.pitch) !== JSON.stringify(changed.pitch)) edits.set(note.id, { type: 'set-pitch', noteId: note.id, pitch: changed.pitch });
        }
      }
      if (edits.size) source.document = scorePerformanceView(applyLeafScoreEdits(source.document, [...edits.values()]).document);
    }
    if (matches(projectNotation(project,idStyle)) || matchesLegacyBody()) return project;
  } catch { /* Keep the complete visible score if the source cannot express the external edit. */ }
  return visible;
}


/** XML indentation between elements is independent of the words and lyrics they contain. */
function notationTree(xml: string): Element {
  const root = parseMusicXml(xml,true).documentElement!;
  for (const parent of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    if (!childElements(parent).length) continue;
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 3 && !node.nodeValue?.trim()) parent.removeChild(node);
    }
  }
  pruneEmptyScoreMetadata(root);
  return root;
}
