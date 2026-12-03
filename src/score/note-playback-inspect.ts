import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { clipNoteInterval, type ClipPlaybackExpression } from './clip-midi-export.js';
import { clipRational } from './clip-time.js';
import { finishPlayback } from './finish-playback.js';
import { indexMusicXml } from './index.js';
import { xmlPlaybackSteps } from './midi-export.js';
import { performanceNotes } from './midi-performance.js';
import { NOTE_PLAYBACK_DEFAULTS, readNotePlayback, resolveNotePlayback, unreadableNotePlaybackFields } from './note-playback.js';
import { playbackBindingKey } from './playback-bindings.js';
import type { ProjectNotation } from './project-notation.js';
import type { ScoreOwnerDocument } from './project.js';
import { sourceNoteProjector } from './source-playback.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { child, parseMusicXml } from './xml.js';

type NotePlaybackInspection = { [Field in keyof Required<ClipPlaybackExpression>]: Required<ClipPlaybackExpression>[Field] | 'unavailable' };
const unavailable: NotePlaybackInspection = {muted:'unavailable', probability:'unavailable', velocityDeviation:'unavailable'};
interface NotePlaybackReading { values: NotePlaybackInspection; isAttack: boolean | undefined }
const unresolved: NotePlaybackReading = {values:unavailable,isAttack:undefined};

function readableExpression(note: Element, recorded?: ClipPlaybackExpression): NotePlaybackInspection {
  const unreadable = unreadableNotePlaybackFields(note);
  if (!unreadable.size) return resolveNotePlayback(note, recorded);
  const authored = readNotePlayback(note);
  return {
    muted: unreadable.has('muted') ? 'unavailable' : authored.muted ?? recorded?.muted ?? NOTE_PLAYBACK_DEFAULTS.muted,
    probability: unreadable.has('probability') ? 'unavailable' : authored.probability ?? recorded?.probability ?? NOTE_PLAYBACK_DEFAULTS.probability,
    velocityDeviation: unreadable.has('velocityDeviation') ? 'unavailable' : authored.velocityDeviation ?? recorded?.velocityDeviation ?? NOTE_PLAYBACK_DEFAULTS.velocityDeviation,
  };
}

function combine(first: NotePlaybackReading | undefined, second: NotePlaybackReading): NotePlaybackReading {
  if (!first) return second;
  const {values:left}=first, {values:right}=second;
  return {
    values: {
      muted: left.muted === right.muted ? left.muted : 'unavailable',
      probability: left.probability === right.probability ? left.probability : 'unavailable',
      velocityDeviation: left.velocityDeviation === right.velocityDeviation ? left.velocityDeviation : 'unavailable',
    },
    isAttack:first.isAttack===second.isAttack?first.isAttack:undefined,
  };
}

export function nativeNotePlaybackReader(document: ScoreDocument, index: ReturnType<typeof indexMusicXml>) {
  const bindings = new Map(document.bindings.map(({noteId, source}) => [noteId, playbackBindingKey(source.groupId, source.sourceId)]));
  const excluded = new Set(bindings.keys());
  type Interval = {start:Fraction; end:Fraction; recorded?:ClipPlaybackExpression};
  let recordings: Map<string, Interval> | undefined;
  function recordedIntervals() {
    if (recordings) return recordings;
    recordings = new Map();
    for (const group of document.groups) {
      if (group.kind === 'clip') {
        const origin = clipRational(group.sourceOrigin);
        for (const source of group.sources) recordings.set(playbackBindingKey(group.id, source.id), {
          ...clipNoteInterval(source, origin), recorded:source,
        });
      } else {
        const ppq = group.performance.ticksPerQuarterNote;
        for (const note of performanceNotes(group.performance)) recordings.set(playbackBindingKey(group.id, note.id), {
          start:new Fraction(note.startTick, ppq), end:new Fraction(note.endTick, ppq),
        });
      }
    }
    return recordings;
  }

  function project(parts?: Set<string>) {
    const uncertain = new Set<string>();
    const xml = finishPlayback(xmlPlaybackSteps(document, parts ? {parts} : {}, {excluded}, true, {index, unavailable:uncertain}));
    const projectNote = sourceNoteProjector(xml, parts);
    const active = new Set(xml.expressions.map(({note, traversal}) => JSON.stringify([note.view.id, traversal])));
    const written = new Map<string, Map<number, NotePlaybackReading>>();
    const recorded = new Map<string, Map<number, {values:NotePlaybackInspection; attackId:string|undefined}>>();
    for (const note of xml.notes) {
      const traversal = note.traversal!;
      const attackId=note.source.view.id;
      const values = note.sourceComplete && !uncertain.has(attackId) ? readableExpression(note.source.element) : undefined;
      for (const id of note.sourceNoteIds) {
        if (!active.has(JSON.stringify([id, traversal]))) continue;
        const visits = written.get(id) ?? new Map<number, NotePlaybackReading>();
        visits.set(traversal, combine(visits.get(traversal), values ? {values,isAttack:attackId===id} : unresolved));
        written.set(id, visits);
      }
    }
    function recordedAttacks(key: string) {
      let visits = recorded.get(key);
      if (visits) return visits;
      visits = new Map();
      recorded.set(key, visits);
      const binding = xml.bindings.get(key), interval = recordedIntervals().get(key);
      if (!binding || !interval) return visits;
      for (const traversal of xml.runs.keys()) {
        const visit = projectNote(binding, interval.start, interval.end, traversal);
        if (!visit || visit.on.compare(0) < 0 || visit.off.compare(visit.on) <= 0) continue;
        const attack = visit.attackNoteId === undefined ? undefined : index.notes.get(visit.attackNoteId);
        const known = attack && !uncertain.has(attack.view.id);
        visits.set(traversal, {values:known?readableExpression(attack.element,interval.recorded):unavailable,attackId:known?attack.view.id:undefined});
      }
      return visits;
    }
    return (id: string, key: string | undefined, traversal: number | undefined) => {
      if (uncertain.has(id)) return unresolved;
      let reading: NotePlaybackReading | undefined;
      if (key === undefined) {
        const visits=written.get(id);
        if (traversal!==undefined) return visits?.get(traversal)??unresolved;
        for (const visit of visits?.values()??[]) reading=combine(reading,visit);
      } else {
        for (const [run,visit] of recordedAttacks(key)) {
          if (traversal===undefined ? !active.has(JSON.stringify([id,run])) : traversal!==run) continue;
          reading=combine(reading,{values:visit.values,isAttack:visit.attackId===undefined?undefined:visit.attackId===id});
        }
      }
      return reading ?? unresolved;
    };
  }
  function tryProject(parts?: Set<string>) {
    try { return project(parts); }
    catch (error) { if (!(error instanceof ScoreError)) throw error; }
  }
  let whole: ReturnType<typeof tryProject>, triedWhole = false;
  const byPart = new Map<string, ReturnType<typeof tryProject>>();
  return (id: string, traversal: number | undefined) => {
    const note = index.notes.get(id);
    if (!note || note.view.kind === 'rest' || note.view.cue || note.alternate) return unresolved;
    const key = bindings.get(id);
    if (key === undefined && !child(note.element, 'tie') && !note.element.hasAttribute('time-only')) return {values:readableExpression(note.element),isAttack:true};
    if (!triedWhole) { triedWhole = true; whole = tryProject(); }
    if (whole) return whole(id, key, traversal);
    const part = note.view.partId;
    if (!byPart.has(part)) byPart.set(part, tryProject(new Set([part])));
    return byPart.get(part)?.(id, key, traversal) ?? unresolved;
  };
}

/** Resolve display aliases through the native attack and its recording identity. */
export function scoreNotePlaybackReader(owner: ScoreOwnerDocument, sourceId: string | undefined,
  projection: Pick<ProjectNotation, 'sourceNode' | 'sourceNativeIndex'> | undefined) {
  const sources = new Map(owner.version === 3 ? owner.sources.map(source => [source.id, source.document]) : [['', owner]]);
  const readers = new Map<string, ReturnType<typeof nativeNotePlaybackReader>>();
  return (id: string): NotePlaybackReading => {
    const node = projection?.sourceNode(id);
    const source = node?.sourceId ?? sourceId ?? '';
    const document = sources.get(source);
    if (!document) return unresolved;
    let read = readers.get(source);
    if (!read) {
      const index = node ? projection!.sourceNativeIndex(source).index : indexMusicXml(parseMusicXml(document.xml, true));
      read = nativeNotePlaybackReader(document, index);
      readers.set(source, read);
    }
    return read(node?.localId ?? id, node?.traversal);
  };
}
