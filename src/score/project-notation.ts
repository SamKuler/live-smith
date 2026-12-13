import { projectWrittenGrace } from './project-written-grace.js';
import { projectLayoutResolver } from './project-layout-position.js';
import { writeProjectDocumentInfo } from './document-info.js';
import { croppedPitchContext, type SustainPitchContext } from './layout-pitch-interval.js';
import { projectPitchView, projectDeclarationDocument, nativePitchView, type ProjectPitchContext } from './layout-pitch.js';
import { localProjectAddress, projectXmlReferences } from './measure-declarations.js';
import type { ScorePitchView, ScoreSourceFingering } from './types.js';
import { bindFingeringCopies, projectFragmentTab, type FingeringCopy } from './project-tab.js';
import type { Element } from '@xmldom/xmldom';
import { projectMeterBars } from './meter-edit.js';
import { effectiveMeters } from './project-timing.js';
import { writtenProjectPlayback } from './midi-export-mixed.js';
import { PlaybackBindingError } from './playback-bindings.js';
import { writeProjectTempo, writeSourceTempos } from './project-tempo-notation.js';
import { inspectEntryWindow } from './overwrite-entry.js';
import type { ScorePosition, WrittenDuration } from './types.js';
import { readNavigation, writeProjectedNavigation } from './symbol-read.js';
import { sectionNoteBeats,writtenNoteBeat } from './section-note-beats.js';
import { writeProjectSections } from './project-sections.js';
import { sectionMarkId } from './section-mark.js';
import { joinPlayback, occurrenceVisits, visitSourceWindow } from './occurrence-playback.js';
import { projectPlaybackRuns, type ProjectPlaybackRun } from './project-midi-window.js';
import Fraction from 'fraction.js';
import { writtenPlaybackClock, writtenWindow, windowCanonicalId } from './project-written-window.js';
import { uiMessage, type UiMessage } from '../i18n/ui-message.js';
import { placedSourceNotation } from './project-source-tail.js';
import { projectDrumAppearances } from './drum-appearance.js';
import { boundPartChannels } from './playback-instruments.js';
import { isScoreSymbolElement } from './symbol-identity.js';
import { placeProjectMeasures, type PlacedPart } from './project-measures.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { decimalText,rational } from './rhythm-time.js';
import { indexMusicXml, scoreSourceTitle } from './index.js';
import { numberGeneratedTies, scoreSustainKeys } from './ties.js';
import type { ScoreProjectV3 } from './project.js';
import { PitchViewError, ScoreError, type ScoreDocumentView, type ScoreTransformTarget } from './types.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml, xmlAddressOwners, xmlReferenceTokens } from './xml.js';

export interface ProjectNode {
  occurrenceId: string;
  sourceId: string;
  localId: string;
  sustainId: string | undefined;
  markingSustains: ReadonlySet<string> | undefined;
  traversal?: number;
  phase?: number;
  fragmentId?:string;
  cropOffset?: Fraction;
  sustainOffset?: Fraction;
}

/** Convert the actual visible rows, retaining the native representation of each source lane. */
export function projectVisiblePitch(xml:string,scope:ProjectPitchContext|undefined,requested?:ScorePitchView) {
  const project=(pitchView:ScorePitchView)=>projectPitchView(xml,pitchView,scope);
  if (requested) return project(requested);
  try { return project('written'); } catch (written) {
    if (!(written instanceof PitchViewError)) throw written;
    try { return project('concert'); } catch (concert) {
      if (!(concert instanceof PitchViewError)) throw concert;
      throw new PitchViewError(uiMessage('Written: {written} Concert: {concert}',{written:written.displayMessage,concert:concert.displayMessage}));
    }
  }
}

/** Staff lanes share one visible part identity across placements and repeat visits. */
export function laneDisplayPrefix(laneId:string):string {
  return laneId.replaceAll('-','.')+'-';
}

/** Each native measure owns its contents. A part supplies the XML shared by all of its measures. */
function materialElements(root: Element): Element[] {
  if (root.namespaceURI || root.localName !== 'part') return [root, ...Array.from(root.getElementsByTagName('*'))];
  const shared = childElements(root).filter(field => field.namespaceURI || field.localName !== 'measure');
  return [root, ...shared.flatMap(field => [field, ...Array.from(field.getElementsByTagName('*'))])];
}

/** The rendered IDs and their owners are assigned together while copying written notation. */
export function projectNotation(owner: ScoreProjectV3, requested?: ScorePitchView | 'native-pitch') {
  const playbackDiagnostics = new Map<string,UiMessage>();
  function readPlayback<T>(read:()=>T) {
    try { return read(); }
    catch (error) {
      if (!(error instanceof PlaybackBindingError) && !(error instanceof ScoreError && error.code === 'unsupported-musicxml')) throw error;
      playbackDiagnostics.set(error.message,error.displayMessage);
    }
  }
  const playback = writtenProjectPlayback(owner);
  const conductor = readPlayback(playback.conductor);
  const partModes=new Map<string,ScorePitchView>();
  const nodes = new Map<string, ProjectNode>();
  const laneMaterial: {root:Element; occurrenceId:string; traversal:number|undefined}[] = [];
  const displays = new Map<string, Map<string, string>>();
  const diagnostics: UiMessage[] = [];
  const channelResets = new Set<Element>();
  const metronomes = new Map<string,boolean>();
  const inputs = new Map(owner.sources.map(source => {
    const notation=placedSourceNotation(source.document).xml;
    const parsed=parseMusicXml(notation,true),root=parsed.documentElement!;
    const index = indexMusicXml(parsed), { notes, view, annotations } = index;
    const clock = measureTimeline(index);
    const sustains = scoreSustainKeys(notes, source.document.bindings);
    const navigation = new Map(annotations.annotations.flatMap(({view})=>view.kind==='navigation'?[[view.id,view] as const]:[]));
    const markingSustains = new Map<string, Set<string>>();
    for (const { view: marking, note } of [...annotations.endpoints, ...annotations.annotations]) {
      const hosts = 'endpoints' in marking ? marking.endpoints.flatMap(endpoint => endpoint.noteId ? [endpoint.noteId] : [])
        : note ? [note.view.id] : [];
      if (!hosts.length) continue;
      const required = markingSustains.get(marking.id) ?? new Set();
      for (const id of hosts) required.add(sustains.get(id)!);
      markingSustains.set(marking.id, required);
    }
    const starts = new Map<string, Fraction>(), sustainStarts = new Map<string, Fraction>();
    for (const note of notes.values()) {
      const start = clock.at(clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!,new Fraction(note.view.at));
      const sustain = sustains.get(note.view.id)!;
      starts.set(note.view.id,start);
      if (!sustainStarts.has(sustain) || start.compare(sustainStarts.get(sustain)!)<0) sustainStarts.set(sustain,start);
    }
    let native=notation===source.document.xml?{document:parsed,index}:undefined;
    const nativeIndex=()=>{
      if (!native) {
        const document=parseMusicXml(source.document.xml,true);
        native={document,index:indexMusicXml(document)};
      }
      return native;
    };
    return [source.id, { root, index, nativeIndex, clock, notes, notation, navigation, starts, sustainStarts, boundChannels:boundPartChannels(source.document.groups), document:source.document, sustains, markingSustains, title: scoreSourceTitle(view.title, view.parts.slice(0, 1)) }] as const;
  }));
  const xml = parseMusicXml('<score-partwise><part-list/></score-partwise>');
  const root = xml.documentElement!, list = child(root, 'part-list')!;
  writeProjectDocumentInfo(root, owner.title, owner.documentInfo);
  if (owner.layoutDefaultsSourceId) {
    const source = inputs.get(owner.layoutDefaultsSourceId)!;
    const defaults = child(source.root,'defaults');
    if (defaults) root.insertBefore(xml.importNode(defaults,true),child(root, 'credit') ?? list);
  }
  const parts: PlacedPart[] = [], writtenLanes = new Set<string>();
  const laneIds = new Map<string, Set<string>>();
  const times = new Map<ReturnType<typeof indexMusicXml>,ReturnType<typeof writtenPlaybackClock>>();
  const timing = (index:ReturnType<typeof indexMusicXml>,clock:MeasureTimeline) => {
    let time=times.get(index); if (!time) {time=writtenPlaybackClock(index,clock);times.set(index,time);} return time;
  };
  const terminalFines: {part:PlacedPart;
    marks:{duration:Fraction; voice?:string; staff?:number}[]}[]=[];
  const regions: {part:PlacedPart; index:ReturnType<typeof indexMusicXml>; partId:string;
    display:(id:string)=>string;time:()=>ReturnType<typeof writtenPlaybackClock>;
    toWritten:(local:Fraction)=>Fraction|undefined; toPerformed:(local:Fraction)=>Fraction}[] = [];
  const windows = new Map<string, ReturnType<typeof writtenWindow>>();
  const visits=[...occurrenceVisits(owner.occurrences)];
  const runs = new Map<string,ProjectPlaybackRun>();
  for (const run of projectPlaybackRuns(visits)) for (const visit of run.visits) runs.set(visit.id, run);
  // Consecutive placements share a performed clock even when the score prints a folded repeat.
  const prior = new Map<string, ScoreProjectV3['occurrences'][number]>();
  const joinNext = new Map<string, string>(), fullSpans = new Map<string, Fraction>();
  const byStart = owner.occurrences.map(item => ({ item, at: rational(item.at ?? '0') })).sort((a,b) => a.at.compare(b.at));
  for (const { item } of byStart) {
    const lane = item.laneId ?? item.id, left = prior.get(lane);
    prior.set(lane, item);
    if (!left) continue;
    if ((left.sourceEnd === undefined || item.sourceEnd === undefined) && !fullSpans.has(item.sourceId)) {
      const source = inputs.get(item.sourceId)!;
      const end = readPlayback(() => playback.sourceEnd(item.sourceId)) ?? readPlayback(() => timing(source.index, source.clock).end);
      if (end) fullSpans.set(item.sourceId, end);
    }
    if (joinPlayback(left, item, fullSpans.get(item.sourceId))) joinNext.set(left.id, item.id);
  }
  const projectSourceTempo = !owner.timing?.tempo && !!conductor?.points.length;
  function visitEnd(visit:typeof visits[number]) {
    const window=visitSourceWindow(visit),source=inputs.get(visit.sourceId)!;
    const span=visit.playLength ? rational(visit.playLength) : window ? window.end.sub(window.start) : timing(source.index,source.clock).end;
    return rational(visit.at??'0').add(span);
  }
  for (const occurrence of visits) {
    const run = runs.get(occurrence.id)!, continuation = run.first.id !== occurrence.id;
    const source = inputs.get(occurrence.sourceId)!;
    const { sustains, markingSustains } = source;
    let window: ReturnType<typeof writtenWindow> | undefined;
    let playbackSpan: Fraction | undefined, naturalTail:Fraction | undefined;
    let range = visitSourceWindow(occurrence);
    let localFine:ReturnType<typeof writtenPlaybackClock> | undefined, globalFine=false, compress=false, renderLength:Fraction|undefined;
    if (!range && (owner.sections?.length || owner.timing || projectSourceTempo)) {
      const time=timing(source.index,source.clock);
      if (time.unfolds && time.end.compare(0)>0) {
        const complete = conductor?.sourceEnd(occurrence.sourceId);
        playbackSpan = complete && complete.compare(time.end)>0 ? complete : time.end;
        if (!time.fine) naturalTail = playbackSpan.sub(time.end);
        range={ start:new Fraction(0),end:playbackSpan };
        if (time.fine) {
          const onset=rational(occurrence.at??'0').add(time.fine.shift?.onset??0);
          // A lengthened final note leaves written tempo controls in its sounding tail.
          // A natural ending uses the existing release and spacer projection for that interval.
          const extendedTempoTail = (projectSourceTempo || owner.timing?.tempo) && time.fine.terminal.compare(time.itinerary.terminal.cursor)>0;
          globalFine=!extendedTempoTail && !!time.fine.shift && visits.every(v=>v===occurrence || visitEnd(v).compare(onset)<=0);
          if (!globalFine) {
            localFine=time;
            const difference=time.fine.terminal.sub(time.itinerary.terminal.cursor);
            if (difference.compare(0)<0 && time.fine.shift) {
              compress=true;
              range={...range,end:time.performedBeat(time.fine.terminal,true)};
            } else if (difference.compare(0)>0) renderLength=time.end.add(difference);
          }
        }
      }
    }
    if (range) {
      const { start, end } = range;
      playbackSpan ??= occurrence.playLength ? rational(occurrence.playLength) : end.sub(start);
      if (run.window?.naturalEnd) {
        const terminal = readPlayback(() => playback.sourceEnd(occurrence.sourceId));
        if (terminal?.equals(run.window.end)) {
          const writtenEnd = timing(source.index,source.clock).end;
          if (end.equals(terminal) || start.compare(writtenEnd) < 0 && end.compare(writtenEnd) >= 0) {
            const tail = terminal.sub(writtenEnd);
            naturalTail = tail.compare(0) > 0 ? tail : new Fraction(0);
          }
        }
      }
      const key = JSON.stringify([occurrence.sourceId, start.toFraction(), end.toFraction(), renderLength?.toFraction()??occurrence.playLength,naturalTail?.toFraction(),
        run.window?.start.toFraction(), run.window?.end.toFraction(), run.window?.naturalEnd]);
      window = windows.get(key);
      if (!window) {
        const length = renderLength ?? (occurrence.playLength ? rational(occurrence.playLength) : undefined);
        try { window = writtenWindow(source.notation,source.document,start,end,false,length,naturalTail,
          { continuation, run:run.window, pedals:()=>readPlayback(()=>playback.pedals(run,occurrence.id)) }); }
        catch (error) {
          if (!(error instanceof ScoreError) || error.code !== 'unsupported-musicxml') throw error;
          diagnostics.push(uiMessage('Source {source}, window {start}–{end}: {reason}',
            { source:source.title, start:start.toFraction(), end:end.toFraction(), reason:error.displayMessage }));
          window = writtenWindow(source.notation,source.document,start,end,true,length,naturalTail);
        }
        windows.set(key,window);
      }
      for (const {part,event,reason} of window.missingPedals) diagnostics.push(uiMessage(reason==='time' ?
        'Part {part}: the current MusicXML reader cannot place CC{controller} value {value} on MIDI port {port}, channel {channel} at playback beat {beat} exactly. The full project and MIDI retain it.' :
        'Part {part}, playback beat {beat}: standalone MusicXML cannot independently restore CC{controller} to {value} on MIDI port {port}, channel {channel}. The full project and MIDI retain it.',
        {part,beat:rational(occurrence.at??'0').add(event.at).toFraction(),controller:event.controller,value:event.value,port:event.port+1,channel:event.channel+1}));
    }
    playbackSpan ??= fullSpans.get(occurrence.sourceId);
    const { root: input, index, clock } = window ?? source;
    // Storage IDs permit hyphens and exclude periods. The separator stays outside the encoded occurrence.
    const prefix = occurrence.id.replaceAll('-', '.').replace(':', '·') + '-';
    const lane = occurrence.laneId ?? occurrence.id;
    const lanePrefix = laneDisplayPrefix(lane);
    const listElements = childElements(child(input, 'part-list')!);
    const partElements = childElements(input, 'part'), material = [...listElements, ...partElements];
    const listed = listElements.flatMap(materialElements);
    const laneAddresses = new Set(listed.flatMap(element => element.hasAttribute('id') ? [element.getAttribute('id')!] : []));
    for (const id of xmlAddressOwners([...listed, ...partElements.flatMap(materialElements)]).keys())
      laneAddresses.add(id);
    const prefixFor = (id: string) => (laneAddresses.has(id) ? lanePrefix : prefix) + id;
    const address = localProjectAddress(material, prefixFor);
    const ids = new Map<string, string>();
    displays.set(occurrence.id, ids);
    for (const [key, target] of window?.inheritedAddresses ?? []) ids.set(key, prefixFor(target));
    for (const [id,useAnchor] of window?.metronomes ?? []) {
      metronomes.set(prefixFor(id),useAnchor);
    }
    function recordDisplay(id: string, display: string, provenance = window && !laneAddresses.has(id) ? windowCanonicalId(id) : undefined) {
      const local = provenance?.localId ?? id;
      if (!ids.has(local)) ids.set(local, display);
      if (provenance || window && laneAddresses.has(id)) {
        const alias = JSON.stringify([provenance?.traversal, local]);
        if (!ids.has(alias)) ids.set(alias, display);
      }
    }

    for (const element of material) {
      const copy = xml.importNode(element, true);
      const ties = { start:new Map<string,Element>(), stop:new Map<string,Element>() };
      if (copy.localName === 'score-part') projectDrumAppearances(copy,prefixFor);
      if (window?.channelResets.size && element.localName === 'part') {
        const originals = Array.from(element.getElementsByTagNameNS(element.namespaceURI,'midi-instrument'));
        const copies = copy.getElementsByTagNameNS(copy.namespaceURI,'midi-instrument');
        for (const [i,patch] of originals.entries()) if (window.channelResets.has(patch)) channelResets.add(copies[i]!);
      }
      for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
        const xmlId = node.getAttribute('xml:id');
        projectXmlReferences(node, address);
        if (xmlId) recordDisplay(xmlId, node.getAttribute('xml:id')!);
        const id = node.getAttribute('id');
        if (id) {
          const display = prefixFor(id);
          if (laneAddresses.has(id)) { const owners = laneIds.get(display) ?? new Set(); owners.add(occurrence.id); laneIds.set(display, owners); }
          const fragment = window?.notes.get(id);
          if (fragment?.boundary?.start) ties.start.set(fragment.boundary.start,node);
          if (fragment?.boundary?.stop) ties.stop.set(fragment.boundary.stop,node);
          const provenance = fragment ?? (window && !laneAddresses.has(id) ? windowCanonicalId(id) : undefined);
          const localId = provenance?.localId ?? id, sustainId = sustains.get(localId);
          recordDisplay(id, display, provenance);
          const navigation=provenance && source.navigation.get(localId);
          if (navigation && !readNavigation(node,node.parentNode!.parentNode! as import('@xmldom/xmldom').Element))
            writeProjectedNavigation(node,navigation);
          if (localFine?.fine && fragment?.traversal===localFine.runs.length-1 && node.localName==='note' && !child(node,'rest')) {
            const end=localFine.fine.ends.get(localId), shown=index.notes.get(id)!;
            const terminal=compress ? localFine.fine.terminal : localFine.itinerary.terminal.cursor;
            if (end && writtenNoteBeat(clock,shown).add(shown.view.duration).equals(terminal)) {
              const nativeRelease=new Fraction(node.getAttribute('release')??0);
              const correction=end.sub(terminal).mul(shown.divisions).add(nativeRelease.compare(0)<0?nativeRelease:0);
              if (!correction.equals(0)) node.setAttribute('release',decimalText(correction));
              else node.removeAttribute('release');
            }
          }
          if (!nodes.has(display)) nodes.set(display, { occurrenceId: occurrence.id, sourceId: occurrence.sourceId, localId, sustainId, markingSustains: markingSustains.get(localId),
            ...(provenance ? { traversal: provenance.traversal } : {}),
            ...(fragment ? { phase:fragment.phase, cropOffset:fragment.cropOffset,
              sustainOffset:source.starts.get(localId)!.add(fragment.cropOffset).sub(source.sustainStarts.get(sustainId!)!) } : {}) });
          node.setAttribute('id', display);
        }
      }
      if (!writtenLanes.has(lane)) {
        (element.localName === 'part' ? root : list).appendChild(copy);
        laneMaterial.push({root:copy, occurrenceId:occurrence.id, traversal:window?.positions.values().next().value?.traversal});
      }
      if (element.localName === 'part') {
        partModes.set(copy.getAttribute('id')!,nativePitchView(source.root));
        const nativePart = element.getAttribute('id')!;
        const channelSource = {measures:source.index.measures.filter(m => m.partId === nativePart), clock:source.clock, boundChannel:source.boundChannels.get(nativePart)};
        const part: PlacedPart = { address, channelSource, visit: occurrence, element: copy, measures: index.measures.filter(m => m.partId === element.getAttribute('id')), clock, at: rational(occurrence.at ?? '0'), ...(continuation && {continuation:true}), ...(window ? { window: { positions:window.positions, spaces:window.spaces, slices:window.slices, ties, sourceClock:source.clock } } : {}), ...(playbackSpan ? { playbackSpan } : {}) };
        if (globalFine) {
          const original=timing(source.index,source.clock);
          if (original.fine?.shift) {
            const originalPart=element.getAttribute('id')!;
            const marks=(original.itinerary.terminal.fine??[]).filter(m=>m.measure.partId===originalPart).map(m=>({
              duration:new Fraction(m.value).div(m.divisions),...(m.voice?{voice:m.voice}:{}),...(m.staff?{staff:m.staff}:{})}));
            if (marks.length) terminalFines.push({part,marks});
          }
        }
        const sourceRange=range;
        const time=()=>timing(index,clock);
        parts.push(part); regions.push({part,index,partId:element.getAttribute('id')!,display:prefixFor,time,
          toWritten(local) {
            if (compress) return time().insideGrace(local) ? undefined : time().writtenBeat(local);
            const original=sourceRange ? timing(source.index,source.clock) : time();
            const start=sourceRange?.start ?? new Fraction(0), p=start.add(local);
            return original.insideGrace(p) ? undefined : original.writtenBeat(p).sub(original.writtenBeat(start));
          },
          toPerformed(local) {
            if (!sourceRange || compress) return time().performedBeat(local);
            const original=timing(source.index,source.clock), first=original.writtenBeat(sourceRange.start);
            return original.performedBeat(first.add(local)).sub(sourceRange.start);
          },
        });
      }
    }
    writtenLanes.add(lane);
  }
  const reference = inputs.get(owner.sources[0]!.id)!;
  const placed = placeProjectMeasures(parts, { measures: reference.index.measures, clock: reference.clock }, channelResets);
  // Number cut unisons together, reserving the numbers of native ties across the same seam.
  const generated = placed.chordTies.filter(([start,stop]) =>
    nodes.get(start.getAttribute('id')!)!.localId === nodes.get(stop.getAttribute('id')!)!.localId);
  if (generated.length) numberGeneratedTies(indexMusicXml(xml).notes,generated,new Map());
  function playbackEnd() {
    return regions.reduce((end,{part,time})=>{
      const stop=part.at.add(part.playbackSpan ?? time().end);
      return stop.compare(end)>0 ? stop : end;
    },new Fraction(0));
  }
  const activeAt = (at:Fraction, region:typeof regions[number]) =>
    at.compare(region.part.at)>=0 && at.compare(region.part.at.add(region.part.playbackSpan ?? region.time().end))<0;
  function locateProjectBeat(at:Fraction) {
      for (const {part,time,toWritten} of regions) {
        const local = at.sub(part.at), duration = part.playbackSpan ?? time().end;
        if (local.compare(0)<0 || local.compare(duration)>=0) continue;
        const written = toWritten(local);
        if (!written || written.compare(part.clock.scoreEnd)>=0) continue;
        return { partId:part.element.getAttribute('id')!, at:placed.placement(part).add(written) };
      }
      if (regions.some(region=>activeAt(at,region)))
        throw new ScoreError('invalid-edit','This section beat falls inside playback time without a written position.');
      return {at};
  }
  if (owner.sections?.length) {
    const end=playbackEnd();
    writeProjectSections(xml,owner.sections,at=>{
      if (at.compare(end)>=0) throw new ScoreError('invalid-edit','Choose a section beat within the project.');
      return locateProjectBeat(at);
    });
  }
  let anchors:Record<string,string> | undefined;
  function sectionAnchors() {
    if (anchors) return anchors;
    anchors = {};
    const cached=new Map<ReturnType<typeof indexMusicXml>,Map<string,Fraction>>();
    for (const {part,index,partId,display,time,toPerformed} of regions) {
      const placement=placed.placement(part);
      let beats=cached.get(index);
      if (!beats) {
        try { beats=sectionNoteBeats(time()); }
        catch (reason) { if (!(reason instanceof ScoreError)) throw reason; beats=new Map(); }
        cached.set(index,beats);
      }
      if (!beats.size && placement.equals(part.at) && !part.playbackSpan) continue;
      for (const [id,note] of index.notes) {
        if (note.view.partId!==partId) continue;
        const written=writtenNoteBeat(part.clock,note), actual=part.at.add(beats.get(id)??toPerformed(written));
        if (!actual.equals(placement.add(written))) anchors[display(id)]=actual.toFraction();
      }
    }
    for (const {originalId,noteId} of bars?.segments??[]) {
      const anchor=anchors[originalId];
      const left=bars!.notes.get(originalId),right=bars!.notes.get(noteId);
      if (anchor && left && right) anchors[noteId]=rational(anchor).add(right.view.at).sub(left.view.at).toFraction();
    }
    return anchors;
  }
  if (terminalFines.length) {
    const completed=indexMusicXml(xml), clock=measureTimeline(completed);
    for (const tail of terminalFines) {
      const partId=tail.part.element.getAttribute('id')!, terminal=placed.placement(tail.part).add(tail.part.clock.scoreEnd);
      const here=clock.locate(partId,terminal,'end');
      if (here.kind!=='measure') throw new ScoreError('invalid-edit','The section position is outside the written project.');
      const measure=here.measure, last=measure.entries.at(-1), divisions=last?.divisions??measure.divisions, cursor=last?.after??new Fraction(0);
      for (const mark of tail.marks) {
        const scoped=mark.voice||mark.staff;
        const direction=scoped?appendElement(measure.element,'direction'):undefined;
        if (direction) {
          appendElement(appendElement(direction,'direction-type'),'words','');
          if (mark.voice) appendElement(direction,'voice',mark.voice);
          if (mark.staff) appendElement(direction,'staff',String(mark.staff));
        }
        const sound=appendElement(direction??measure.element,'sound');
        sound.setAttribute('fine',decimalText(mark.duration.mul(divisions)));
        if (!here.offset.equals(cursor)) appendElement(sound,'offset',decimalText(here.offset.sub(cursor).mul(divisions)));
        const right=childElements(measure.element,'barline').find(bar=>(bar.getAttribute('location')??'right')==='right');
        if (right) measure.element.insertBefore(direction??sound,right);
      }
    }
  }
  const fingeringVisit = (occurrenceId: string, traversal?: number) => JSON.stringify([occurrenceId, traversal]);
  const canCopyFingerings = (windows.size > 0 || !!owner.timing?.meter) &&
    [...inputs.values()].some(source => source.index.view.notes.some(note => note.tab));
  function fingeringReaders() {
    const readers = new Map<string, Element[]>();
    for (const body of [...laneMaterial, ...placed.referenceBodies()]) {
      const key = fingeringVisit(body.occurrenceId, body.traversal), group = readers.get(key) ?? [];
      for (const element of materialElements(body.root)) {
        if (Array.from(element.attributes).some(attr => xmlReferenceTokens(element, attr).length)) group.push(element);
      }
      if (group.length) readers.set(key, group);
    }
    return readers;
  }
  // Rebar can move attributed elements between the original measures and visits.
  let readers = canCopyFingerings && owner.timing?.meter ? fingeringReaders() : undefined;
  const timingGlyphs: Record<string, string> = {};
  let bars: ReturnType<typeof projectMeterBars> | undefined;
  const missingTempo = (at:Fraction) => diagnostics.push(uiMessage(
    'The current MusicXML reader cannot place the project tempo at playback beat {beat} exactly. The full project and MIDI retain it.',
    {beat:at.toFraction()}));
  if (owner.timing) {
    const end = playbackEnd();
    if (
      [...(owner.timing.meter ?? []), ...(owner.timing.tempo ?? [])].some(
        (e) => rational(e.at).compare(end) >= 0 || ('ramp' in e && e.ramp && rational(e.ramp.endAt).compare(end) > 0)
      )
    )
      throw new ScoreError('invalid-edit', 'Choose project timing positions within the arrangement.');
    if (owner.timing.meter) {
      const events = effectiveMeters(owner.timing.meter).map(event => {
        const start=rational(event.at), written=locateProjectBeat(start).at;
        const short=event.pickup??event.firstBarLength;
        if (short===undefined) return {...event,at:written.toFraction()};
        const end=locateProjectBeat(start.add(short)).at;
        if (end.compare(written)<=0) throw new ScoreError('invalid-edit','Choose a first bar with a positive written duration.');
        const length=end.sub(written).toFraction();
        return {...event,at:written.toFraction(),...(event.pickup ? {pickup:length} : {firstBarLength:length})};
      });
      bars = projectMeterBars(xml, events, timingGlyphs);
      for (const { originalId, noteId } of bars.segments) {
        const origin = nodes.get(originalId),
          left = bars.notes.get(originalId),
          right = bars.notes.get(noteId);
        if (!origin?.sustainId || !left || !right) continue;
        const distance = rational(right.view.at).sub(left.view.at);
        const src = inputs.get(origin.sourceId)!;
        const initial = src.starts.get(origin.localId)!.sub(src.sustainStarts.get(origin.sustainId!)!);
        nodes.set(noteId, {
          ...origin,
          fragmentId: noteId,
          cropOffset: distance.add(origin.cropOffset ?? 0),
          sustainOffset: distance.add(origin.sustainOffset ?? initial),
        });
      }
    }
    if (owner.timing.tempo) writeProjectTempo(xml, owner.timing.tempo, timingGlyphs, metronomes, missingTempo,
      at=>regions.find(region=>activeAt(at,region))?.part.element.getAttribute('id') ?? undefined, conductor?.positions);
  }
  if ((windows.size || bars) && [...inputs.values()].some(input => input.index.view.notes.some(note => note.grace))) {
    readPlayback(() => projectWrittenGrace(xml, nodes, id => {
      const source = inputs.get(id)!;
      return timing(source.index, source.clock);
    }, diagnostics, !!bars));
  }
  if (projectSourceTempo && conductor) {
    writeSourceTempos(xml, conductor.points, metronomes, missingTempo);
  } else if (!owner.timing?.tempo && metronomes.size && conductor) {
    writeSourceTempos(xml, [], metronomes, missingTempo);
  }
  function originalPosition<T extends { partId: string; measureIndex?: number; offset?: string; location?: string }>(
    p: T
  ): T {
    if (!bars || p.measureIndex === undefined) return p;
    const source = bars.after.measureMap.get(JSON.stringify([p.partId, p.measureIndex]));
    const offset = p.location === 'right' ? source?.span : rational(p.offset ?? '0');
    if (!source || !offset || offset.compare(0) < 0 || offset.compare(source.span) > 0)
      throw new ScoreError('invalid-edit', 'Choose a position within the written measure.');
    if (source.span.equals(0)) {
      // Several cadenza measures can share a beat. Rebar retains their individual elements.
      const original = [...bars.before.measureMap.values()].find(measure => measure.element === source.element);
      if (original) return { ...p, measureIndex:original.measureIndex };
    }
    const at = bars.after.start(source).add(offset),
      target = bars.before.locate(p.partId, at, offset.equals(source.span) ? 'end' : 'start');
    if (target.kind !== 'measure') throw new ScoreError('invalid-edit', 'Choose a beat inside a source occurrence.');
    if (p.location && !(p.location === 'left' ? target.offset.equals(0) : target.offset.equals(target.measure.span)))
      throw new ScoreError('invalid-edit', 'Choose an original measure boundary or edit the source.');
    return {
      ...p,
      measureIndex: target.measure.measureIndex,
      ...(p.offset !== undefined ? { offset: target.offset.toFraction() } : {}),
    };
  }
  const measures = {
    ...placed,
    originalPosition,
    sourceClock: (sourceId: string) => inputs.get(sourceId)!.clock,
    display(...args: Parameters<typeof placed.display>) {
      const old = placed.display(...args);
      if (!old || !bars) return old;
      const part = args[1],
        measure = bars.before.measureMap.get(JSON.stringify([part, old.measureIndex]))!,
        at = bars.before.start(measure).add(old.offset);
      if (measure.span.equals(0)) {
        const retained = [...bars.after.measureMap.values()].find(candidate => candidate.element === measure.element);
        if (retained) return { ...old, measureIndex:retained.measureIndex };
      }
      const target = bars.after.locate(part, at, at.equals(bars.after.scoreEnd) ? 'end' : 'start');
      return target.kind === 'measure'
        ? { measureIndex: target.measure.measureIndex, offset: target.offset.toFraction() }
        : undefined;
    },
  };
  // Replaced timing declarations and clipped tie endpoints lose their editable aliases.
  if (owner.timing || windows.size) {
    const visible = new Set(Array.from(root.getElementsByTagName('*')).map((el) => el.getAttribute('id')));
    for (const key of nodes.keys()) if (!visible.has(key)) nodes.delete(key);
  }
  const segments=new Map<string,SustainPitchContext>(),visibleStarts=new Map<string,Fraction>();
  const visitSustain=(node:ProjectNode)=>JSON.stringify([node.occurrenceId,node.traversal,node.sustainId]);
  for (const [id,node] of nodes) {
    if (!node.sustainId) continue;
    const source=inputs.get(node.sourceId)!, note=source.notes.get(node.localId);
    if (!note?.view.pitch) continue;
    const offset=node.sustainOffset??source.starts.get(node.localId)!.sub(source.sustainStarts.get(node.sustainId)!);
    const key=visitSustain(node),before=visibleStarts.get(key);
    if (!before || offset.compare(before)<0) visibleStarts.set(key,offset);
    if (!node.cropOffset || node.cropOffset.equals(0)) continue;
    const context=croppedPitchContext(source.clock,note,node.cropOffset);
    if (context) segments.set(id,context);
  }
  const references: Record<string, ScoreSourceFingering> = {};
  let occupied: Set<string> | undefined;
  function fragmentAddress(display: string, id: string) {
    occupied ??= new Set(xmlAddressOwners([root, ...Array.from(root.getElementsByTagName('*'))]).keys());
    let target = display + '·fingering·' + id;
    while (occupied.has(target)) target = 'ls·' + target;
    occupied.add(target);
    return target;
  }
  if (canCopyFingerings && segments.size) {
    readers ??= fingeringReaders();
    const groups = new Map<string, { node: ProjectNode; copies: FingeringCopy[] }>();
    for (const part of childElements(root, 'part')) for (const measure of childElements(part, 'measure')) {
      for (const element of childElements(measure, 'note')) {
        const id = element.getAttribute('id')!, context = segments.get(id);
        if (!context) continue;
        const node = nodes.get(id)!, note = inputs.get(node.sourceId)!.notes.get(node.localId)!;
        const fields = projectFragmentTab(element, note, context);
        if (!fields) continue;
        references[id] = { sourceId: node.sourceId, localNoteId: node.localId, measureIndex: note.view.measureIndex, staff: note.view.staff };
        const key = fingeringVisit(node.occurrenceId, node.traversal), group = groups.get(key) ?? {node, copies:[]};
        group.copies.push({localNote:node.localId, display:id, fields});
        groups.set(key, group);
      }
    }
    for (const [key, {node, copies}] of groups) {
      const addresses = displays.get(node.occurrenceId)!;
      const retained = (id: string) => node.traversal === undefined ? addresses.get(id) :
        addresses.get(JSON.stringify([node.traversal, id])) ?? addresses.get(JSON.stringify([null,id]));
      bindFingeringCopies(copies, readers.get(key) ?? [], retained, fragmentAddress);
    }
  }
  const pitchContext: ProjectPitchContext = {parts: partModes, segments, nativeNote(id) {
    const origin = nodes.get(id);
    return origin && inputs.get(origin.sourceId)!.nativeIndex().index.notes.get(origin.localId);
  }};
  const generatedSymbolIds = owner.sections?.map(section => sectionMarkId(section.id)) ?? [];
  const symbolOrdinals = new Map<string, number>();
  const nativeSymbolIds = new Map<string, ReadonlySet<string | null>>();
  const elements = [root, ...Array.from(root.getElementsByTagName('*'))];
  const symbolAddresses = new Set(xmlAddressOwners(elements).keys());
  for (const element of elements) {
    if (!isScoreSymbolElement(element)) continue;
    let id = element.getAttribute('id');
    if (!id) {
      let host = element.parentNode as Element;
      while (host !== root && !host.getAttribute('id')) host = host.parentNode as Element;
      const key = [host.getAttribute('id') ?? 'score', element.localName, element.getAttribute('type') ?? 'mark'].join('·');
      const ordinal = (symbolOrdinals.get(key) ?? 0) + 1;
      symbolOrdinals.set(key, ordinal);
      id = 'ls·project·symbol·' + key + '·' + ordinal;
      while (symbolAddresses.has(id)) id = 'ls·' + id;
      symbolAddresses.add(id);
      element.setAttribute('id', id);
    }
    const origin = nodes.get(id);
    if (origin) {
      let native = nativeSymbolIds.get(origin.sourceId);
      if (!native) {
        native = new Set(Array.from(inputs.get(origin.sourceId)!.nativeIndex().document.getElementsByTagName('*'))
          .filter(isScoreSymbolElement).map(node => node.getAttribute('id')));
        nativeSymbolIds.set(origin.sourceId, native);
      }
      if (native.has(origin.localId)) continue;
    }
    // Visible projection addresses locate generated notation; only native nodes own source writes.
    nodes.delete(id);
    generatedSymbolIds.push(id);
  }
  const assembled=serializeMusicXml(xml);
  const visible=requested === 'native-pitch' ? {xml:assembled,pitchView:nativePitchView(root)} : projectVisiblePitch(assembled,pitchContext,requested);
  diagnostics.push(...playbackDiagnostics.values());
  const view: ScoreDocumentView & {pitchView:ScorePitchView} = { ...visible, format: 'musicxml', version: 1, revision: owner.revision,
    ...(generatedSymbolIds.length ? { generatedSymbolIds } : {}),
    ...(Object.keys(references).length ? { sourceFingerings: references } : {}), ...(diagnostics.length ? { diagnostics } : {}) };
  let clock: MeasureTimeline | undefined;
  let boundaries:ReturnType<typeof projectLayoutResolver>|undefined;
  function layoutResolver() {
    clock ??= bars?.after ?? measureTimeline(indexMusicXml(xml));
    return boundaries ??= projectLayoutResolver(clock,bars?.origins,placed,id=>{
      const source=inputs.get(id)!, native=source.nativeIndex().index;
      return {written:source.clock,native:native===source.index?source.clock:measureTimeline(native),runs:readPlayback(()=>timing(source.index,source.clock).runs)??[]};
    });
  }
  function writtenTarget(target: ScoreTransformTarget): ScoreTransformTarget {
    if (!('sharedAt' in target)) return target;
    clock ??= measureTimeline(indexMusicXml(xml));
    const where = clock.locate(target.partId, rational(target.sharedAt));
    if (where.kind === 'measure') return { partId: target.partId, measureIndex: where.measure.measureIndex, offset: where.offset.toFraction() };
    if (where.before && where.start.equals(target.sharedAt)) return { partId: target.partId, measureIndex: where.before.measureIndex, offset: where.before.span.toFraction() };
    throw new ScoreError('invalid-edit', 'Choose a written beat in the full score or open the source to edit a gap.');
  }
  function entrySpan(sourceId: string, position: ScorePosition, duration: WrittenDuration, overwrite: boolean) {
    const source = inputs.get(sourceId)!;
    const { start, end, noteIds } = inspectEntryWindow(source.index, position, duration, overwrite);
    const sustains = new Set(noteIds.map(id => source.sustains.get(id)!));
    return { start, end, sustains };
  }
  const sources = Array.from(inputs, ([id, source]) => ({ id, title: source.title }));
  function displayId(occurrence: string, id: string, traversal?: number, visibleOnly = false) {
    const ids = displays.get(occurrence);
    const common = ids?.get(id);
    const result = traversal === undefined || common && laneIds.has(common) ? common : ids?.get(JSON.stringify([traversal,id]));
    return visibleOnly && result && !xml.getElementById(result) ? undefined : result;
  }
  let fragmentsByMember: Map<string, { id: string; start: Fraction; end: Fraction }[]> | undefined;
  function displayNoteAt(occurrence: string, traversal: number | undefined, localId: string, offset: Fraction) {
    const first = displayId(occurrence,localId,traversal);
    const node = first && nodes.get(first);
    if (first && node && node.localId === localId && offset.equals(node.cropOffset ?? 0)) return first;
    const key = (visit: string, pass: number | undefined, id: string) => JSON.stringify([visit,pass,id]);
    if (!fragmentsByMember) {
      fragmentsByMember = new Map();
      const visibleNotes = bars?.notes ?? indexMusicXml(xml).notes;
      for (const [id, node] of nodes) {
        const note = node.sustainId && visibleNotes.get(id);
        if (!note) continue;
        const member = key(node.occurrenceId, node.traversal, node.localId);
        const fragments = fragmentsByMember.get(member) ?? [];
        const start = node.cropOffset ?? new Fraction(0);
        fragments.push({ id, start, end: start.add(note.view.duration) });
        fragmentsByMember.set(member, fragments);
      }
    }
    return fragmentsByMember.get(key(occurrence,traversal,localId))?.find(f => f.start.equals(offset) || f.start.compare(offset) < 0 && offset.compare(f.end) < 0)?.id;
  }
  function wholeSourceVisit(sourceId:string) {
    const placements=visits.filter(visit=>visit.sourceId===sourceId);
    return placements.length===1 && !visitSourceWindow(placements[0]!) && !placements[0]!.playLength;
  }
  return { view, layoutResolver, pitchContext, sources, visits, joinNext, wholeSourceVisit, displayNoteAt, visibleSustainStart(node:ProjectNode) {return visibleStarts.get(visitSustain(node));}, timing:owner.timing, timingGlyphs, entrySpan, sourceNativeIndex(sourceId:string) { return inputs.get(sourceId)!.nativeIndex(); }, sourceClock(sourceId:string) { return inputs.get(sourceId)!.clock; }, sourceDeclarations(sourceId:string,mode?:ScorePitchView,id?:string) {
    const source=inputs.get(sourceId)!;
    if (!mode || mode===nativePitchView(source.root)) return source.index.declarations;
    return indexMusicXml(projectDeclarationDocument(source.document.xml,mode,id)).declarations;
  }, sectionAnchors, get playbackEnd() { return playbackEnd(); }, writtenTarget, measures, displayId,
    sourceNode(id:string) {return nodes.get(id);},
    resolve(id: string, occurrence?: string): ProjectNode {
      const node = nodes.get(id);
      if (!node) throw new ScoreError('invalid-edit', 'Choose an item in the current full score.');
      return occurrence && laneIds.get(id)?.has(occurrence) ? { ...node, occurrenceId: occurrence } : node;
    } };
}

export type ProjectNotation = ReturnType<typeof projectNotation>;
