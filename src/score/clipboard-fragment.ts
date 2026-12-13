import type { ScoreLayout } from './types.js';
import { capturePassageDirections, passageDirectionIndex, type PassageDirection } from './passage-directions.js';
import { capturePassageNotation } from './passage-notation.js';
import Fraction from 'fraction.js';
import { measureTimeline } from './measure-timeline.js';
import { XMLSerializer, type Element } from '@xmldom/xmldom';
import { prepareTransformXml } from './event-transform-xml.js';
import { assignedTupletStartId } from './rhythm-tuplets.js';
import { assertLayoutEventMembers, resolveTransformSelection } from './event-transform-plan.js';
import { indexMusicXml, scoreSourceTitle } from './index.js';
import { performanceNotes } from './midi-performance.js';
import { snapshotScoreDocument } from './snapshot.js';
import { child, childElements, childText, orderedChild, parseMusicXml, replaceText } from './xml.js';
import { appendOrderedNoteChild } from './operations.js';
import { drumAppearances } from './drum-appearance.js';
import type { DrumAppearance } from './instrument-definition.js';
import { clipboardInstrumentRoutes, type ClipboardInstrumentFields } from './clipboard-instrument-routes.js';
import { encodeScoreClipboard } from './clipboard-codec.js';
import { ScoreError, type ScoreDocument } from './types.js';

/** Expand logical events against the same source identities used for edits. */
export function selectScoreClipboard(document: ScoreDocument, noteIds: readonly string[], anchorNoteId: string, layout?:Pick<ScoreLayout,'partSelections'|'partIds'>) {
  if (!Array.isArray(noteIds) || !noteIds.length || noteIds.length > 4096 || noteIds.some(id => typeof id !== 'string' || !id) || typeof anchorNoteId !== 'string' || !anchorNoteId) throw new ScoreError('invalid-edit', 'Choose up to 4096 score events.');
  const source = snapshotScoreDocument(document);
  const xml = parseMusicXml(source.xml), index = indexMusicXml(xml);
  const bound = new Map(source.bindings.map(binding => [binding.noteId, binding.source]));
  const peers = (id: string) => {
    const value = bound.get(id);
    return value ? source.bindings.filter(binding => binding.source.groupId === value.groupId && binding.source.sourceId === value.sourceId).map(binding => binding.noteId) : undefined;
  };
  const selection = resolveTransformSelection(index, noteIds, anchorNoteId, peers);
  if (selection.selected.size > 4096) throw new ScoreError('invalid-edit', 'The selection contains too many score segments.');
  assertLayoutEventMembers(layout,index,selection.selected);
  return { source, xml, index, selection, bound };
}

/** Capture only selected logical events and the source data they consume. */
export function captureScoreClipboardFragment(document: ScoreDocument, noteIds: readonly string[], anchorNoteId: string) {
  return captureSelection(selectScoreClipboard(document, noteIds, anchorNoteId), noteIds, anchorNoteId).fragment;
}

export function captureScorePassage(document: ScoreDocument, noteIds: readonly string[], anchorNoteId: string, layout?:Pick<ScoreLayout,'partIds'|'partSelections'|'hiddenWords'>) {
  const selected = selectScoreClipboard(document, noteIds, anchorNoteId,layout);
  const { fragment, clock, anchor, partIds, notation } = captureSelection(selected, noteIds, anchorNoteId);
  const index = passageDirectionIndex(selected.index, layout);
  const { directions, display } = capturePassageDirections(index, clock, anchor, partIds, fragment);
  const explicit = new Set(noteIds);
  const notes = [...selected.selection.selected].sort().map(id => [id, selected.index.notes.get(id)!.view.kind === 'rest' && !explicit.has(id)]);
  const parts = new Set(selected.selection.events.map(notes => notes[0]!.view.partId));
  const sourceTitle = scoreSourceTitle(selected.index.view.title, selected.index.view.parts.filter(part => parts.has(part.id)));
  // Layouts can hide individual words while retaining exactly the same notes.
  const nativeParts = new Map([...partIds].map(([native, local]) => [local, native]));
  const nativeLanes = new Map(fragment.lanes.map(lane => [lane.id, [nativeParts.get(lane.part), lane.staff, lane.voice]]));
  const identity = { notes, directions: directions.map(({lane, ...mark}) => ({ lane: nativeLanes.get(lane), ...mark })) };
  return { text: encodeScoreClipboard(directions.length ? { ...fragment, directions } : fragment).text,
    identity, sourceTitle, notation: () => notation(index, display) };
}

function captureSelection({ source, xml, index, selection, bound }: ReturnType<typeof selectScoreClipboard>, noteIds: readonly string[], anchorNoteId: string) {
  const clock=measureTimeline(index);
  const sharedAt=(note:typeof selection.anchor)=>clock.at(clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!,new Fraction(note.view.at));
  const {routes,selectedInstrument} = clipboardInstrumentRoutes(index,clock,selection.events,source.groups);
  const prepared = prepareTransformXml(xml, index, selection.selected, 'copy');
  // Keep admission-assigned starts recognizable while the fragment is a temporary source document.
  for (const [original,copy] of prepared.elementCopies) {
    const id = assignedTupletStartId(original);
    if (id) copy.setAttribute('id',id);
  }
  prepared.writeFragmentReferences();
  const serializer = new XMLSerializer();
  const walk = (element: Element): Element[] => [element, ...childElements(element).flatMap(walk)];
  const parts: { id: string; name: string; instruments: string[]; players: string[]; appearances?: (DrumAppearance & {id:string})[] }[] = [];
  const partIds = new Map<string, string>();
  for (const sourcePart of new Set([...selection.selected].map(id => index.notes.get(id)!.view.partId))) {
    const id = `part-${parts.length + 1}`; partIds.set(sourcePart, id);
    const declaration = childElements(child(xml.documentElement!, 'part-list')!, 'score-part').find(value => value.getAttribute('id') === sourcePart)!;
    const instrumentDefs = childElements(declaration).filter(value => ['score-instrument', 'midi-instrument'].includes(value.localName!));
    const declaredMidi = new Map(childElements(declaration,'midi-instrument').map(item => [item.getAttribute('id'),item]));
    const playerDefs = childElements(declaration, 'player');
    const mappedInstruments = new Map<string,{original:string; id:string; route?:ClipboardInstrumentFields}>();
    const playerIds = new Map<string, string>();
    const selected = [...selection.selected].map(noteId => index.notes.get(noteId)!).filter(note => note.view.partId === sourcePart);
    function instrument(original:string, note:typeof selected[number]) {
      const played = original === selectedInstrument(note) ? routes.get(note.view.id) : undefined;
      const midi = declaredMidi.get(original);
      const route = played && midi ? Object.fromEntries(Object.entries(played)
        .filter(([field,value]) => {
          const declared = childText(midi,field) ?? (field === 'midi-bank' || field === 'midi-program' ? '1' : undefined);
          return declared !== value;
        })) : {};
      const key = JSON.stringify([original,route]);
      let entry = mappedInstruments.get(key);
      if (!entry) {
        entry = {original,id:`instrument-${parts.length + 1}-${mappedInstruments.size + 1}`,...(Object.keys(route).length ? {route} : {})};
        mappedInstruments.set(key,entry);
      }
      return entry.id;
    }
    const player = (original: string) => { let mapped = playerIds.get(original); if (!mapped) { mapped = `player-${parts.length + 1}-${playerIds.size + 1}`; playerIds.set(original, mapped); } return mapped; };
    for (const note of selected) {
      const clone = prepared.noteCopies.get(note.view.id)!;
      const explicit = childElements(clone, 'instrument');
      if (!explicit.length && note.view.kind === 'pitched') {
        const id = selectedInstrument(note);
        if (id) appendOrderedNoteChild(clone,'instrument').setAttribute('id',id);
      }
      if (!explicit.length && note.view.kind === 'unpitched') {
        const defaults = childElements(declaration, 'score-instrument');
        if (defaults.length === 1) appendOrderedNoteChild(clone, 'instrument').setAttribute('id', defaults[0]!.getAttribute('id')!);
        else if (defaults.length > 1) throw new ScoreError('invalid-edit', 'Choose an explicitly assigned percussion instrument before copying.');
      }
      const columns = prepared.figuredBassCopies.get(clone) ?? [];
      for (const element of [clone, ...columns.map(c => c.element)].flatMap(walk)) {
        for (const attr of Array.from(element.attributes)) if ((attr.namespaceURI || element.namespaceURI) && /(?:ref|refs|href)$/iu.test(attr.localName ?? attr.name)) throw new ScoreError('unsupported-musicxml', 'This selection contains an opaque XML reference.');
        if (!element.namespaceURI && ['instrument', 'play'].includes(element.localName!) && element.hasAttribute('id')) element.setAttribute('id', instrument(element.getAttribute('id')!,note));
        if (!element.namespaceURI && ['assess', 'wait', 'other-listen'].includes(element.localName!) && element.hasAttribute('player')) element.setAttribute('player', player(element.getAttribute('player')!));
      }
    }
    const instruments = [...mappedInstruments.values()].flatMap(({original,id,route}) => {
      const definitions = instrumentDefs.filter(definition => definition.getAttribute('id') === original);
      if (!definitions.length) throw new ScoreError('invalid-edit','The selected note refers to an undeclared instrument or player.');
      return definitions.map(definition => {
        const clone = definition.cloneNode(true) as Element;
        clone.setAttribute('id',id);
        if (route && clone.localName === 'midi-instrument') {
          const order = ['midi-channel','midi-name','midi-bank','midi-program','midi-unpitched','volume','pan','elevation'];
          for (const [field,value] of Object.entries(route)) replaceText(orderedChild(clone,field,order),value);
        }
        return serializer.serializeToString(clone);
      });
    });
    const players = playerDefs.filter(definition => playerIds.has(definition.getAttribute('id')!)).map(definition => {
      const clone = definition.cloneNode(true) as Element; clone.setAttribute('id', playerIds.get(definition.getAttribute('id')!)!); return serializer.serializeToString(clone);
    });
    if ([...playerIds.keys()].some(key => !playerDefs.some(value => value.getAttribute('id') === key))) throw new ScoreError('invalid-edit', 'The selected note refers to an undeclared instrument or player.');
    const defaults = drumAppearances(declaration);
    const appearances = [...mappedInstruments.values()].flatMap(({original,id}) => {
      const appearance = defaults.get(original);
      return appearance ? [{id,...appearance}] : [];
    });
    parts.push({ id, name: index.view.parts.find(value => value.id === sourcePart)!.name, instruments, players, ...(appearances.length ? {appearances} : {}) });
  }
  const laneIds = new Map<string, string>(), lanes: { id: string; part: string; voice: string; staff: number }[] = [];
  const lane = (part: string, voice: string, staff: number) => {
    const key = JSON.stringify([part, voice, staff]);
    let id = laneIds.get(key);
    if (!id) { id = `lane-${laneIds.size + 1}`; laneIds.set(key, id); lanes.push({ id, part: partIds.get(part)!, voice, staff }); }
    return id;
  };
  const chords = new Map<string, string>(), groupIds = new Map<string, string>();
  const groups: ({ id: string; kind: 'midi'; ppq: number; notes: { id: string; velocity: number; releaseVelocity: number; off: 'note-off' | 'note-on-zero'; startResidualTicks: string; endResidualTicks: string; route: string }[]; routes: { id: string; channel: number }[] } | { id: string; kind: 'clip'; notes: { id: string; velocity?: number; releaseVelocity?: number; muted?: boolean; probability?: number; velocityDeviation?: number; startResidualBeats: string; endResidualBeats: string }[] })[] = [];
  const localSources = new Map<string, { group: string; note: string }>();
  const midiLookup = new Map<string, { notes: Map<string, ReturnType<typeof performanceNotes>[number]>; events: Map<string, Extract<typeof source.groups[number], { kind: 'midi' }>['performance']['tracks'][number]['events'][number]>; residuals: Map<string, Extract<typeof source.groups[number], { kind: 'midi' }>['endpointResiduals'][number]> }>();
  const sourceFor = (groupId: string, sourceId: string) => {
    const key = JSON.stringify([groupId, sourceId]), existing = localSources.get(key); if (existing) return existing;
    const group = source.groups.find(value => value.id === groupId)!;
    let groupName = groupIds.get(groupId);
    if (!groupName) {
      groupName = `group-${groups.length + 1}`; groupIds.set(groupId, groupName);
      groups.push(group.kind === 'midi' ? { id: groupName, kind: 'midi', ppq: group.performance.ticksPerQuarterNote, notes: [], routes: [] } : { id: groupName, kind: 'clip', notes: [] });
    }
    const out = groups.find(value => value.id === groupName)!;
    const noteName = `source-${out.notes.length + 1}`;
    const own=source.bindings.filter(value=>value.source.groupId===groupId&&value.source.sourceId===sourceId).map(value=>index.notes.get(value.noteId)!).sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
    const first=own[0]!,last=own.at(-1)!,startDelta=new Fraction(first.view.at).sub(sharedAt(first)),endDelta=new Fraction(last.view.at).sub(sharedAt(last));
    if (group.kind === 'midi' && out.kind === 'midi') {
      let lookup = midiLookup.get(group.id);
      if (!lookup) {
        lookup = { notes: new Map(performanceNotes(group.performance).map(value => [value.id, value])), events: new Map(group.performance.tracks.flatMap(track => track.events.map(event => [event.id, event] as const))), residuals: new Map(group.endpointResiduals.map(value => [value.sourceId, value])) };
        midiLookup.set(group.id, lookup);
      }
      const note = lookup.notes.get(sourceId)!, off = lookup.events.get(note.offEventId)!, residual = lookup.residuals.get(sourceId)!;
      let route = out.routes.find(value => value.id === JSON.stringify([note.trackId, note.channel]));
      if (!route) { route = { id: JSON.stringify([note.trackId, note.channel]), channel: note.channel }; out.routes.push(route); }
      out.notes.push({ id: noteName, velocity: note.velocity, releaseVelocity: note.releaseVelocity, off: off.kind === 'channel' && off.status >> 4 === 9 ? 'note-on-zero' : 'note-off', startResidualTicks: new Fraction(residual.startTicks).add(startDelta.mul(group.performance.ticksPerQuarterNote)).toFraction(), endResidualTicks: new Fraction(residual.endTicks).add(endDelta.mul(group.performance.ticksPerQuarterNote)).toFraction(), route: route.id });
    } else if (group.kind === 'clip' && out.kind === 'clip') {
      const note = group.sources.find(value => value.id === sourceId)!;
      const residual = group.endpointResiduals.find(value => value.sourceId === sourceId)!;
      const { velocity, releaseVelocity, muted, probability, velocityDeviation } = note;
      out.notes.push({ id: noteName, ...(velocity !== undefined ? { velocity } : {}), ...(releaseVelocity !== undefined ? { releaseVelocity } : {}), ...(muted !== undefined ? { muted } : {}), ...(probability !== undefined ? { probability } : {}), ...(velocityDeviation !== undefined ? { velocityDeviation } : {}), startResidualBeats: new Fraction(residual.startBeats).add(startDelta).toFraction(), endResidualBeats: new Fraction(residual.endBeats).add(endDelta).toFraction() });
    } else throw new ScoreError('invalid-edit', 'The selected source group is invalid.');
    const result = { group: groupName, note: noteName }; localSources.set(key, result); return result;
  };
  const anchor = sharedAt(selection.anchor);
  const events = selection.events.map((notes, i) => {
    const root = notes[0]!, key = JSON.stringify([root.view.partId, root.chordLeaderId]);
    let chord = chords.get(key); if (!chord) { chord = `chord-${chords.size + 1}`; chords.set(key, chord); }
    const binding = bound.get(root.view.id);
    const tuplet = selection.tuplets.get(root.view.id);
    const members = tuplet ? tuplet.members ?? [...index.notes.values()].filter(note => note.view.partId === root.view.partId && note.view.voice === root.view.voice && note.view.staff===root.view.staff && !note.view.grace && new Fraction(note.view.at).compare(tuplet.start) >= 0 && new Fraction(note.view.at).add(note.view.duration).compare(tuplet.end) <= 0) : [];
    const tupletFirst=tuplet?members.find(note=>new Fraction(note.view.at).equals(tuplet.start))!:undefined;
    const tupletLast=tuplet?members.find(note=>new Fraction(note.view.at).add(note.view.duration).equals(tuplet.end))!:undefined;
    const segments = notes.map(note => {
      const clone = prepared.noteCopies.get(note.view.id)!;
      const figuredBass = prepared.figuredBassCopies.get(clone)?.map(({element, divisions}) => ({
        xml: serializer.serializeToString(element), divisions: divisions.toFraction(),
      }));
      return { ...(figuredBass && { figuredBass }), id: clone.getAttribute('id')!, lane: lane(note.view.partId, note.view.voice, note.view.staff), at: sharedAt(note).sub(anchor).toFraction(), duration: new Fraction(note.view.duration).toFraction(), divisions: note.divisions, xml: serializer.serializeToString(clone), context: { transpose: note.transpose, ...(note.transposeDiatonic !== undefined ? { transposeDiatonic: note.transposeDiatonic } : {}), ...(note.clef !== undefined ? { clef: note.clef } : {}), ...(note.tuning ? { tuning: note.tuning.map(value => value ?? null) } : {}) } };
    });
    return { id: `event-${i + 1}`, kind: root.view.kind, chord, structural: root.view.kind === 'rest' && !noteIds.includes(root.view.id), segments, ...(tuplet ? { tuplet: { ...(tupletFirst ? {staff:tupletFirst.view.staff} : {}), start: sharedAt(tupletFirst!).sub(anchor).toFraction(), end: sharedAt(tupletLast!).add(tupletLast!.view.duration).sub(anchor).toFraction(), complete: members.every(note => selection.selected.has(note.view.id)), template: serializer.serializeToString(tuplet.template) } } : {}), ...(binding ? { source: sourceFor(binding.groupId, binding.sourceId) } : {}) };
  });
  // Replace source track identities with fragment-local route identities.
  for (const group of groups) if (group.kind === 'midi') group.routes.forEach((route, i) => {
    const old = route.id; route.id = `route-${i + 1}`;
    for (const note of group.notes) if (note.route === old) note.route = route.id;
  });
  const anchorClone = prepared.noteCopies.get(anchorNoteId)!;
  const fixedRelations = prepared.fixedRelations.map(relation => ({ endpoints: relation.endpoints.map(id => prepared.noteCopies.get(id)!.getAttribute('id')!), fixed: relation.fixed.map(value => ({ at: (value.rightBoundary?clock.rightBoundary(clock.measureMap.get(JSON.stringify([value.partId,value.measureIndex]))!):clock.at(clock.measureMap.get(JSON.stringify([value.partId,value.measureIndex]))!,value.at)).sub(anchor).toFraction(), xml: serializer.serializeToString(value.element) })) }));
  return { clock, anchor, partIds, fragment: { version: 1 as const, anchor: anchorClone.getAttribute('id')!, parts, lanes, events, groups, fixedRelations },
    notation: (marked: ReturnType<typeof indexMusicXml>, display: ReadonlyMap<Element, Element>) => {
      try { return capturePassageNotation(marked, clock, prepared, partIds, parts, display); }
      catch(error) { if(error instanceof ScoreError) return undefined; throw error; }
    } };
}

export type ScoreClipboardFragment = ReturnType<typeof captureScoreClipboardFragment> & { directions?: PassageDirection[] };
export function prepareScoreClipboard(document: ScoreDocument, noteIds: readonly string[], anchorNoteId: string, layout?:Pick<ScoreLayout,'partSelections'|'partIds'>) {
  const selected=selectScoreClipboard(document,noteIds,anchorNoteId,layout);
  return encodeScoreClipboard(captureSelection(selected,noteIds,anchorNoteId).fragment);
}
