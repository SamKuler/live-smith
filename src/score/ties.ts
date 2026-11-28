import { playbackPasses } from './global-controls.js';
import { hasPlaybackPitch, type PlaybackNoteContext } from './playback-note.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { appendVisualTie, TIE_EDGES, visualTies, type TieEdge } from './note-ties.js';
import type { IndexedScoreNote } from './index.js';
import { child, childElements, childText } from './xml.js';
import { ScoreError, type ScoreDocumentV2 } from './types.js';

function percussionInstruments(note: IndexedScoreNote): string[] | { unspecified: string } {
  const explicit = childElements(note.element, 'instrument').map(element => element.getAttribute('id')!);
  if (explicit.length) return [...new Set(explicit)].sort();
  const declared = childElements(note.partDeclaration, 'score-instrument').map(element => element.getAttribute('id')!);
  return declared.length <= 1 ? declared : { unspecified: note.view.id };
}

/** Musical identity shared by tie indexing and fragment admission. */
export function tiePitchIdentity(note: IndexedScoreNote): unknown {
  const unpitched = child(note.element, 'unpitched');
  return unpitched ? [childText(unpitched, 'display-step'), childText(unpitched, 'display-octave'), percussionInstruments(note)] : note.view.midiPitch;
}

export function soundTieAtPass(note:IndexedScoreNote,type:'start'|'stop',pass:number):boolean {
  return childElements(note.element,'tie').some(tie=>{
    if(tie.getAttribute('type')!==type) return false;
    const only=playbackPasses(tie.getAttribute('time-only'));
    return !only || only.includes(pass);
  });
}
export function tieNumber(note: IndexedScoreNote, type: 'start' | 'stop'): string | undefined {
  const sound = childElements(note.element, 'tie').some(tie => tie.getAttribute('type') === type);
  const marks = childElements(note.element, 'notations').flatMap(notation => childElements(notation, 'tied'));
  const mark = marks.find(tie => tie.getAttribute('type') === type);
  return mark ? mark.getAttribute('number') ?? '1' : sound ? '1' : undefined;
}

/** Check closed tie boundaries within an ordered, continuous source event. */
export function assertCompleteSourceTies(notes: readonly IndexedScoreNote[]): void {
  let previousStart: string | undefined;
  for (const [index, note] of notes.entries()) {
    const stop = tieNumber(note, 'stop'), start = tieNumber(note, 'start');
    if (stop !== previousStart || (index > 0 && stop === undefined) || (index === notes.length - 1 && start !== undefined)) {
      throw new ScoreError('invalid-edit', 'A source must form one continuous score event.');
    }
    previousStart = start;
  }
}

export interface ScoreTieIndex {
  /** Ambiguous components keep each written note identity independent. */
  groups: ReadonlyMap<string, readonly IndexedScoreNote[]>;
  ambiguous: ReadonlySet<string>;
}

function writtenBoundary(note: IndexedScoreNote, edge: TieEdge) {
  const time = edge === 'start' ? new Fraction(note.view.at).add(note.view.duration).toFraction() : note.view.at;
  return [note.view.partId, note.view.voice, note.view.kind, tiePitchIdentity(note), time];
}

export type SoundTieBoundaries = Map<Element, Partial<Record<TieEdge,Set<string>>>>;

/** A connection must be unique both in the written score and at every performed MIDI boundary. */
export function numberGeneratedTies(notes: ReadonlyMap<string, IndexedScoreNote>, pairs: readonly [Element, Element][], sound: SoundTieBoundaries) {
  if (!pairs.length) return;
  const generated = {start:new Set(pairs.map(pair => pair[0])), stop:new Set(pairs.map(pair => pair[1]))};
  const used = new Map<string, Set<number>>();
  function keys(note: IndexedScoreNote, edge: TieEdge) {
    return [JSON.stringify(writtenBoundary(note,edge)), ...(sound.get(note.element)?.[edge] ?? [])];
  }
  const connections = pairs.map(([start,stop]) => {
    const domains = new Set([...keys(notes.get(start.getAttribute('id')!)!,'start'),...keys(notes.get(stop.getAttribute('id')!)!,'stop')]);
    for (const domain of domains) if (!used.has(domain)) used.set(domain,new Set());
    return {start,stop,domains};
  });
  for (const note of notes.values()) for (const edge of TIE_EDGES) {
    if (generated[edge].has(note.element)) continue;
    const number = tieNumber(note,edge);
    if (number !== undefined) for (const domain of keys(note,edge)) used.get(domain)?.add(Number(number));
  }
  for (const {start,stop,domains} of connections) {
    const head = visualTies(start).find(mark => mark.getAttribute('type') === 'start');
    const preferred = Number(head?.getAttribute('number') ?? 1);
    const available = (number:number) => [...domains].every(domain => !used.get(domain)!.has(number));
    const number = available(preferred) ? preferred : Array.from({length:16},(_,i) => i+1).find(available);
    if (number === undefined) throw new ScoreError('invalid-edit','All tie numbers are occupied at this boundary.');
    if (number !== preferred) {
      (head ?? appendVisualTie(start,'start')).setAttribute('number',String(number));
      (visualTies(stop).find(mark => mark.getAttribute('type') === 'stop') ?? appendVisualTie(stop,'stop')).setAttribute('number',String(number));
    }
    for (const domain of domains) used.get(domain)!.add(number);
  }
}

function writtenTieKey(note:IndexedScoreNote, edge:TieEdge) {
  const number=tieNumber(note,edge);
  if (number!==undefined && note.view.kind!=='rest') return JSON.stringify([...writtenBoundary(note,edge),number]);
}

export function writtenTieBoundaries(notes:Iterable<IndexedScoreNote>) {
  return tieBoundaries(notes,writtenTieKey,true);
}

/** Index exact tie boundaries once for a document revision. Staff changes are valid within a tie. */
export function indexScoreTies(notes: Iterable<IndexedScoreNote>, distinguishAlternate = true): ScoreTieIndex {
  const entries = [...notes];
  const connections = indexTieConnections(entries, writtenTieKey, distinguishAlternate);
  const groups = new Map(connections.groups);
  for (const note of entries) if (connections.ambiguous.has(note.view.id)) groups.set(note.view.id, [note]);
  return { groups, ambiguous: connections.ambiguous };
}

/** Renditions keep recorded unisons independent, even when their written tie endpoints share a number. */
export function scoreSustainKeys(notes: ReadonlyMap<string, IndexedScoreNote>, bindings: ScoreDocumentV2['bindings'] | Map<string,string>, distinguishAlternate = true): Map<string, string> {
  const bound = bindings instanceof Map ? new Map(bindings) : new Map(bindings.map(({ noteId, source }) => [noteId, JSON.stringify(['binding', source.groupId, source.sourceId])]));
  const written = indexScoreTies([...notes.values()].filter(note => !bound.has(note.view.id)), distinguishAlternate);
  for (const [id, group] of written.groups) bound.set(id, JSON.stringify(['note', group[0]!.view.id]));
  return bound;
}

export interface PlaybackTieIndex {
  groups: ReadonlyMap<string, readonly IndexedScoreNote[]>;
  uncertain: ReadonlySet<string>;
}
export type PlaybackTieNote = PlaybackNoteContext & { start: Fraction; end: Fraction };
/** Complete source relations retain sounding candidates and uncertainty before navigation. */
export function indexPlaybackTies(notes: Iterable<PlaybackTieNote>, applies: (note: IndexedScoreNote, value: string | null) => boolean,
  voiceOf = (note: IndexedScoreNote) => note.view.voice): PlaybackTieIndex {
  const sounding = new Map([...notes].filter(note => hasPlaybackPitch(note.source) && note.velocity !== 0 && applies(note.source, note.source.element.getAttribute('time-only'))).map(note => [note.source, note]));
  const boundary = (note: PlaybackTieNote, type: 'start' | 'stop') => {
    const source = note.source;
    if (!childElements(source.element, 'tie').some(tie => tie.getAttribute('type') === type && applies(source, tie.getAttribute('time-only')))) return undefined;
    return JSON.stringify([source.view.partId, voiceOf(source), note.port, note.channel, (type === 'start' ? note.end : note.start).toFraction(), tieNumber(source, type)]);
  };
  const connections = indexTieConnections(sounding.keys(), (source, type) => {
    const note = sounding.get(source)!, key = boundary(note, type);
    return key === undefined ? undefined : JSON.stringify([key, note.pitch]);
  });
  const uncertain = new Set([...connections.ambiguous, ...connections.incomplete]);
  // An unmapped pitch can share a boundary with any pitch on the same route.
  const unknownPitchBoundaries = new Set<string>();
  for (const note of sounding.values()) if (note.pitch === undefined) for (const type of ['start', 'stop'] as const) {
    const key = boundary(note, type); if (key !== undefined) unknownPitchBoundaries.add(key);
  }
  for (const note of sounding.values()) {
    const unknown = note.pitch === undefined || note.velocity === undefined || (['start', 'stop'] as const).some(type => {
      const key = boundary(note, type); return key !== undefined && unknownPitchBoundaries.has(key);
    });
    if (unknown) for (const member of connections.groups.get(note.source.view.id)!) uncertain.add(member.view.id);
  }
  return { groups: connections.groups, uncertain };
}

type TieBoundaryKey = (note: IndexedScoreNote, edge: TieEdge) => string | undefined;

function* tieBoundaries(notes: Iterable<IndexedScoreNote>, boundaryFor: TieBoundaryKey, distinguishAlternate=false) {
  const boundaries = new Map<string, { starts: IndexedScoreNote[]; stops: IndexedScoreNote[] }>();
  for (const note of notes) {
    for (const type of ['start', 'stop'] as const) {
      const key = boundaryFor(note, type);
      if (key === undefined) continue;
      const boundary = boundaries.get(key) ?? { starts: [], stops: [] };
      boundary[type === 'start' ? 'starts' : 'stops'].push(note); boundaries.set(key, boundary);
    }
  }
  // Match complete printed copies separately at a shared boundary. A unique tie can cross staves.
  function separateCopies(boundary: {starts: IndexedScoreNote[]; stops: IndexedScoreNote[]}) {
    if (distinguishAlternate && boundary.starts.length > 1 && boundary.stops.length > 1) {
      const copies = [false, true].map(alternate => ({
        starts:boundary.starts.filter(note => note.alternate === alternate),
        stops:boundary.stops.filter(note => note.alternate === alternate),
      }));
      if (copies.every(copy => copy.starts.length && copy.stops.length)) return copies;
    }
    return [boundary];
  }
  for (const boundary of boundaries.values()) yield* separateCopies(boundary);
}

/** Notes at a common numbered boundary can share a sounding connection once their MIDI route is resolved. */
export function possibleSoundTieGroups(notes: readonly IndexedScoreNote[], onset: (note: IndexedScoreNote) => Fraction) {
  return indexTieConnections(notes, (note, edge) => {
    const number = tieNumber(note, edge);
    if (number === undefined) return;
    const start = onset(note);
    return JSON.stringify([note.view.partId, number, (edge === 'start' ? start.add(note.view.duration) : start).toFraction()]);
  }).groups;
}

export function indexTieConnections(notes: Iterable<IndexedScoreNote>, boundaryFor: (note: IndexedScoreNote, type: 'start' | 'stop') => string | undefined, distinguishAlternate = false) {
  const entries=[...notes], adjacent=new Map(entries.map(note=>[note,new Set<IndexedScoreNote>()]));
  const ambiguous=new Set<string>(), incomplete=new Set<string>();
  for (const { starts, stops } of tieBoundaries(entries,boundaryFor,distinguishAlternate)) {
    if (!starts.length || !stops.length) { for (const note of [...starts, ...stops]) incomplete.add(note.view.id); continue; }
    const members = [...starts, ...stops], first = members[0]!;
    for (const note of members) {
      adjacent.get(first)!.add(note); adjacent.get(note)!.add(first);
      if (starts.length > 1 || stops.length > 1) ambiguous.add(note.view.id);
    }
  }
  const groups = new Map<string, readonly IndexedScoreNote[]>(), visited = new Set<IndexedScoreNote>();
  for (const entry of entries) {
    if (visited.has(entry)) continue;
    const group = [entry]; visited.add(entry);
    for (let position = 0; position < group.length; position++) for (const next of adjacent.get(group[position]!)!) {
      if (!visited.has(next)) { visited.add(next); group.push(next); }
    }
    const uncertain = group.some(note => ambiguous.has(note.view.id)), missing = group.some(note => incomplete.has(note.view.id));
    for (const note of group) {
      if (uncertain) ambiguous.add(note.view.id);
      if (missing) incomplete.add(note.view.id);
      groups.set(note.view.id, group);
    }
  }
  return { groups, ambiguous, incomplete };
}

export function assertUnambiguousTie(index: Pick<ScoreTieIndex, 'ambiguous'>, noteId: string): void {
  if (index.ambiguous.has(noteId)) throw new ScoreError('invalid-edit', 'This unison tie is ambiguous. Separate the voices before changing its pitch.');
}

export function requireTiedNotes(index: ScoreTieIndex, noteId: string): readonly IndexedScoreNote[] {
  assertUnambiguousTie(index, noteId);
  return index.groups.get(noteId)!;
}

/** A pitch gesture edits one sustained note, including its written tie segments. */
export function tiedNotes(selected: IndexedScoreNote, notes: Iterable<IndexedScoreNote>): IndexedScoreNote[] {
  return [...requireTiedNotes(indexScoreTies(notes), selected.view.id)];
}
