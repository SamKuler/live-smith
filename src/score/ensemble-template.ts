import { randomUUID } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import { buildEmptyScoreDocument, importScoreDocument } from './document.js';
import { SCORE_METER_BEAT_TYPES } from './ensemble-template-contract.js';
import { appendDrumAppearance, drumAppearances } from './drum-appearance.js';
import { indexMusicXml } from './index.js';
import { nativePitchView } from './layout-pitch-interval.js';
import { FULL_SCORE_LAYOUT_ID, snapshotLayouts } from './layouts.js';
import { measureDeclarations, writeMeasureSetup } from './measure-declarations.js';
import { isLocalMeter } from './meter-scope.js';
import { groups } from './part-groups.js';
import { readPartRange, writePartRange } from './part-range.js';
import type { ScoreOwnerDocument } from './project.js';
import { projectNotation, projectVisiblePitch } from './project-notation.js';
import { applyStructureEdit } from './structure.js';
import { ScoreError, type ScoreDocument, type ScoreLayout, type ScoreMeter, type ScorePitchView } from './types.js';
import { MAX_SCORE_XML_ELEMENTS, appendElement, child, childElements, childText, directText, parseMusicXml, serializeMusicXml } from './xml.js';

/** The XML holds one generated rest measure per part and carries no source reference. */
export interface ScoreEnsembleTemplate {
  xml: string;
  layouts: ScoreLayout<never>[];
  meter: ScoreMeter | null;
}

const defaultMeter = { beats: 4, beatType: 4 };
const fresh = (kind: string) => 'ls-' + kind + '-' + randomUUID();
const invalid = (message = 'Choose a valid score template.') => new ScoreError('invalid-edit', message);

const graphics = {
  defaults: ['scaling','concert-score','page-layout','system-layout','staff-layout'],
  scaling: ['millimeters','tenths'],
  print: ['page-layout','system-layout','staff-layout'],
  'staff-layout': ['staff-distance'],
  'system-layout': ['system-margins','system-distance','top-system-distance','system-dividers'],
  'system-margins': ['left-margin','right-margin'],
  'system-dividers': ['left-divider','right-divider'],
  'page-layout': ['page-height','page-width','page-margins'],
  'page-margins': ['left-margin','right-margin','top-margin','bottom-margin'],
};
const notation = {
  staves: [],
  key: ['cancel','fifths','mode','key-step','key-alter','key-accidental','key-octave'],
  clef: ['sign','line','clef-octave-change'],
  'staff-details': ['staff-type','staff-lines','line-detail','staff-tuning','capo','staff-size'],
  'staff-tuning': ['tuning-step','tuning-alter','tuning-octave'],
  transpose: ['diatonic','chromatic','octave-change','double'],
  'for-part': ['part-clef','part-transpose'],
  'part-clef': ['sign','line','clef-octave-change'],
  'part-transpose': ['diatonic','chromatic','octave-change','double'],
  'part-name-display': ['display-text','accidental-text'],
  'part-abbreviation-display': ['display-text','accidental-text'],
  'group-name-display': ['display-text','accidental-text'],
  'group-abbreviation-display': ['display-text','accidental-text'],
  'part-group': ['group-name','group-name-display','group-abbreviation','group-abbreviation-display','group-symbol','group-barline','group-time'],
  'score-instrument': ['instrument-name','instrument-abbreviation','instrument-sound','solo','ensemble'],
  'midi-instrument': ['midi-channel','midi-bank','midi-program','midi-unpitched'],
};
const printStyle = ['default-x','default-y','relative-x','relative-y','font-family','font-style','font-size','font-weight','color','print-object','halign','valign'];
const decoration = [...printStyle,'justify','underline','overline','line-through','rotation','letter-spacing','line-height','xml:lang','xml:space','enclosure'];
const attributes: Readonly<Record<string, readonly string[]>> = {
  key: ['number',...printStyle], cancel: ['location'], 'key-accidental': ['smufl'], 'key-octave': ['number','cancel'],
  clef: ['number','additional','size','after-barline',...printStyle],
  'staff-details': ['number','show-frets','print-object','print-spacing'],
  'staff-tuning': ['line'], 'line-detail': ['line','width','color','print-object'], 'staff-size': ['scaling'],
  transpose: ['number'], 'for-part': ['number'], double: ['above'],
  'part-name': decoration, 'part-abbreviation': decoration,
  'part-name-display': ['print-object'], 'part-abbreviation-display': ['print-object'],
  'display-text': decoration, 'accidental-text': decoration,
  'group-symbol': printStyle, 'group-name': decoration, 'group-abbreviation': decoration,
  'group-name-display': ['print-object'], 'group-abbreviation-display': ['print-object'],
  'part-symbol': ['top-staff','bottom-staff',...printStyle],
  'group-barline': ['color'], 'left-divider': printStyle, 'right-divider': printStyle,
  'staff-layout': ['number'], 'page-margins': ['type'],
};

function copyField(parent: Element, source: Element, fields: Readonly<Record<string, readonly string[]>>): Element {
  const name = source.localName!;
  const allowedChildren = fields[name];
  const output = appendElement(parent, name, allowedChildren?.length ? undefined : directText(source));
  for (const key of attributes[name] ?? []) {
    const value = source.getAttributeNode(key);
    if (value) output.setAttributeNS(value.namespaceURI, value.name, value.value);
  }
  for (const field of childElements(source)) {
    if (!field.namespaceURI && allowedChildren?.includes(field.localName!)) copyField(output, field, fields);
  }
  return output;
}

function copyDefaults(root: Element, origin: Element, mode: ScorePitchView) {
  const source = child(origin, 'defaults');
  const output = source ? copyField(root, source, graphics) : appendElement(root, 'defaults');
  const concert = child(output, 'concert-score');
  if (concert && mode === 'written') output.removeChild(concert);
  if (!concert && mode === 'concert') {
    const flag = appendElement(output,'concert-score');
    const next = childElements(output).find(node => node.localName !== 'scaling' && node !== flag);
    if (next) output.insertBefore(flag, next);
  }
  if (!childElements(output).length) root.removeChild(output);
}

function copyPrint(measure: Element, source: Element | undefined) {
  if (!source) return;
  for (const print of childElements(source, 'print')) {
    const safe = copyField(measure, print, graphics);
    if (!childElements(safe).length) measure.removeChild(safe);
  }
}

function copyPart(list: Element, from: Element, id: string) {
  const scorePart = appendElement(list, 'score-part');
  scorePart.setAttribute('id', id);
  for (const field of childElements(from).filter(node => !node.namespaceURI)) {
    if (['part-name','part-abbreviation','part-name-display','part-abbreviation-display'].includes(field.localName!))
      copyField(scorePart, field, notation);
  }
  const range = readPartRange(from);
  if (range) writePartRange(scorePart, range);
  const appearance = drumAppearances(from);
  const aliases = new Map<string, string>();
  for (const field of childElements(from,'score-instrument')) {
    const oldId = field.getAttribute('id')!, target = fresh('instrument');
    aliases.set(oldId, target);
    const drum = appearance.get(oldId);
    if (drum) appendDrumAppearance(scorePart, target, drum);
  }
  for (const field of childElements(from,'score-instrument'))
    copyField(scorePart, field, notation).setAttribute('id', aliases.get(field.getAttribute('id')!)!);
  for (const field of childElements(from,'midi-instrument')) {
    const target = aliases.get(field.getAttribute('id')!);
    if (target) copyField(scorePart, field, notation).setAttribute('id', target);
  }
}

interface GroupBoundary {element: Element; number: number; order: number}

function partList(source: Element, kept: ReadonlySet<string>) {
  const starts = new Map<string, GroupBoundary[]>(), stops = new Map<string, GroupBoundary[]>();
  const matched = groups(source, true).sort((a,b) => a.startOrder - b.startOrder);
  for (const [index, group] of matched.entries()) {
    const members = group.members.filter(part => kept.has(part));
    if (!members.length) continue;
    for (const [map, id, element, order] of [[starts, members[0]!, group.start, group.startOrder],[stops, members.at(-1)!, group.stop, group.stopOrder]] as const) {
      const values = map.get(id) ?? [];
      values.push({element, number:index + 1, order});
      map.set(id, values);
    }
  }
  return {starts, stops, count: matched.length};
}

function appendGroups(target: Element, boundaries: GroupBoundary[] | undefined, type: 'start' | 'stop', firstGroup: number) {
  for (const {element, number} of boundaries?.sort((a,b) => a.order - b.order) ?? []) {
    const group = copyField(target, element, notation);
    group.setAttribute('type', type);
    group.setAttribute('number', String(firstGroup + number));
  }
}

function openingMeter(open: ReturnType<typeof measureDeclarations>): ScoreMeter | null {
  if (open.staves > MAX_SCORE_XML_ELEMENTS) throw invalid('MusicXML exceeds the document structure limit.');
  if (!open.clockTime) return null;
  const meters = Array.from({length: open.staves}, (_,index) => {
    const written = open.time(index + 1);
    const time = index === 0 || (written && isLocalMeter(written)) ? open.clockTime : written;
    if (!time || child(time,'senza-misura') || childElements(time, 'beats').length !== 1 || childElements(time, 'beat-type').length !== 1 ||
        child(time, 'interchangeable')) return null;
    const beatsText = childText(time,'beats')?.trim() ?? '';
    if (!/^\d+$/u.test(beatsText)) return null;
    const beats = Number(beatsText), beatType = Number(childText(time,'beat-type'));
    return beats >= 1 && beats <= 32 && SCORE_METER_BEAT_TYPES.includes(beatType) ? {beats,beatType} : null;
  });
  return sharedMeter(meters);
}

function sharedMeter(meters: (ScoreMeter | null)[]) {
  const first = meters[0];
  return first && meters.every(meter => meter?.beats === first.beats && meter.beatType === first.beatType) ? first : null;
}

function documentSource(xml: string) {
  const document = parseMusicXml(xml, true), root = document.documentElement!;
  const index = indexMusicXml(document);
  const byPart = new Map<string, typeof index.measures>();
  for (const measure of index.measures) {
    const measures = byPart.get(measure.partId) ?? [];
    measures.push(measure);
    byPart.set(measure.partId, measures);
  }
  return {root, byPart, list: child(root, 'part-list')!, mode: nativePitchView(root)};
}
type NotationSource = ReturnType<typeof documentSource>;

function blanks(input: {title: string; measures: number; meter: ScoreMeter}, source: NotationSource,
  aliases: ReadonlyMap<string, string>, firstGroup = 0) {
  const boundaries = partList(source.list, new Set(aliases.keys()));
  const parts = childElements(source.list, 'score-part').flatMap(declaration => {
    const from = declaration.getAttribute('id')!, id = aliases.get(from);
    if (!id) return [];
    const native = source.byPart.get(from) ?? [];
    const opening = measureDeclarations(native, 0, true);
    const partSymbol = native[0]?.entries.filter(entry => entry.before.equals(0) && entry.node.nodeType === 1 &&
      entry.node.localName === 'attributes' && !entry.node.namespaceURI)
      .flatMap(entry => childElements(entry.node as Element,'part-symbol')).at(-1);
    return [{id, staffCount: opening.staves,
      declare(list: Element) {
        appendGroups(list, boundaries.starts.get(from), 'start', firstGroup);
        copyPart(list, declaration, id);
        appendGroups(list, boundaries.stops.get(from), 'stop', firstGroup);
      },
      setup(attributes: Element) {
        const detached = attributes.ownerDocument!.createElement('attributes');
        if (partSymbol) copyField(detached,partSymbol,notation);
        for (const field of opening.values.values()) {
          if (field.localName === 'time') continue;
          copyField(detached, field, notation);
        }
        writeMeasureSetup(attributes, childElements(detached));
      },
      print(measure: Element) { copyPrint(measure, native[0]?.element); },
    }];
  });
  const document = buildEmptyScoreDocument(input, parts, {
    defaults: root => copyDefaults(root, source.root, source.mode),
    nextId: () => fresh('mark'),
  });
  const canonicalIds = [...aliases.values()];
  if (parts.every((part,index) => part.id === canonicalIds[index]))
    return {document, groupCount: boundaries.count};
  const ordered = parseMusicXml(document.xml,true);
  applyStructureEdit(ordered,{type:'reorder-parts',partIds:canonicalIds});
  return {document:{...document,xml:serializeMusicXml(ordered)}, groupCount: boundaries.count};
}

function templateLayouts(layouts: readonly ScoreLayout<unknown>[], aliases: ReadonlyMap<string, string>, root: Element) {
  const settings:ScoreLayout<never>[]=layouts.map(layout => {
    const partIds = layout.partIds?.map(id => {
      const mapped = aliases.get(id);
      if (!mapped) throw invalid('A template layout refers to a missing part.');
      return mapped;
    });
    return {id: layout.id === FULL_SCORE_LAYOUT_ID ? layout.id : fresh('layout'), name: layout.name,
      ...(partIds ? {partIds} : {}), ...(layout.page ? {page: layout.page} : {}),
      ...(layout.frontMatter && {frontMatter:{...layout.frontMatter}}),
      ...(layout.pageOverrides && {pageOverrides:layout.pageOverrides}),
      ...(layout.multiMeasureRests ? {multiMeasureRests:{splitBefore:[]}} : {}),
    };
  });
  snapshotLayouts(settings,root,()=>undefined);
  return settings;
}

const placeholder = {title:'', measures:1, meter:defaultMeter};
const partIds = (root: Element) => childElements(root, 'part').map(part => part.getAttribute('id')!);
function partMeter(source: NotationSource, id: string) {
  return openingMeter(measureDeclarations(source.byPart.get(id) ?? [],0,true));
}

function projectEnsemble(owner: Extract<ScoreOwnerDocument,{version:3}>, byId: Map<string,string>) {
  const visible = projectNotation(owner,'native-pitch');
  const whole = parseMusicXml(visible.view.xml, true).documentElement!;
  const output = parseMusicXml('<score-partwise/>');
  const root = output.documentElement!;
  copyDefaults(root, whole, 'written');
  const list = appendElement(root,'part-list');
  const lanes = new Set<string>(), meters: (ScoreMeter | null)[] = [];
  const sources = new Map<string, NotationSource>(), pitchModes = new Map<string,ScorePitchView>();
  let firstGroup = 0;
  const laidOutParts = new Map(childElements(whole,'part').map(part => [part.getAttribute('id')!,child(part,'measure')]));
  for (const occurrence of owner.occurrences) {
    const lane = occurrence.laneId ?? occurrence.id;
    if (lanes.has(lane)) continue;
    lanes.add(lane);
    const sourceId = occurrence.sourceId;
    const source = sources.get(sourceId) ?? documentSource(owner.sources.find(item => item.id === sourceId)!.document.xml);
    sources.set(sourceId,source);
    const aliases = new Map<string, string>(), printSources = new Map<string,Element>();
    for (const original of partIds(source.root)) {
      const canonical = visible.displayId(occurrence.id, original);
      if (!canonical) continue;
      const id = fresh('part');
      aliases.set(original,id);
      pitchModes.set(id,source.mode);
      byId.set(canonical,id);
      meters.push(partMeter(source,original));
      const measure = laidOutParts.get(canonical);
      if (measure && childElements(measure,'print').length) printSources.set(id,measure);
    }
    if (!aliases.size) continue;
    const blankLane = blanks(placeholder, source, aliases, firstGroup);
    firstGroup += blankLane.groupCount;
    const laneRoot = parseMusicXml(blankLane.document.xml,true).documentElement!;
    for (const entry of childElements(child(laneRoot,'part-list')!)) list.appendChild(output.importNode(entry,true));
    for (const part of childElements(laneRoot,'part')) {
      const next = output.importNode(part,true) as Element;
      root.appendChild(next);
      const print = printSources.get(next.getAttribute('id')!);
      if (!print) continue;
      const measure = child(next,'measure')!;
      for (const previous of childElements(measure,'print')) measure.removeChild(previous);
      const first = measure.firstChild;
      copyPrint(measure,print);
      for (const field of childElements(measure,'print')) measure.insertBefore(field,first);
    }
  }
  if (!byId.size) throw invalid('Choose a score with parts.');
  const {xml} = projectVisiblePitch(serializeMusicXml(output),{parts:pitchModes,segments:new Map()});
  return {document:importScoreDocument(xml), meter:sharedMeter(meters)};
}

export function captureScoreEnsemble(owner: ScoreOwnerDocument): ScoreEnsembleTemplate {
  let result: {document: ScoreDocument; meter: ScoreMeter | null};
  const byId = new Map<string, string>();
  if (owner.version === 3) result = projectEnsemble(owner,byId);
  else {
    const source = documentSource(owner.xml);
    const ids = partIds(source.root);
    for (const id of ids) byId.set(id, fresh('part'));
    result = {...blanks(placeholder, source, byId), meter:sharedMeter(ids.map(id => partMeter(source,id)))};
  }
  const {xml} = result.document, root = parseMusicXml(xml,true).documentElement!;
  return {xml, layouts:templateLayouts(owner.layouts ?? [],byId,root), meter:result.meter};
}

export function createScoreFromEnsemble(template: ScoreEnsembleTemplate, options: {title: string; measures: number; meter?: ScoreMeter}): ScoreDocument {
  const meter = options.meter ?? template.meter;
  if (!meter) throw invalid('Choose a time signature for this score template.');
  const source = documentSource(template.xml);
  const aliases = new Map(partIds(source.root).map(id => [id,fresh('part')]));
  const {document} = blanks({...options,meter}, source, aliases);
  const layouts = templateLayouts(template.layouts,aliases,parseMusicXml(document.xml,true).documentElement!);
  return {...document, ...(layouts.length ? {layouts} : {})};
}

export function scoreEnsembleParts(template: ScoreEnsembleTemplate): string[] {
  const root = parseMusicXml(template.xml,true).documentElement!;
  return childElements(child(root,'part-list')!,'score-part').map(part => childText(part,'part-name') ?? '');
}
