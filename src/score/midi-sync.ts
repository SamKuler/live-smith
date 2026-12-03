import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { sourceBackend, type SourceOperations } from './source-sync.js';
import { endpointResiduals } from './midi-endpoints.js';
import { roundTick } from './rhythm-time.js';
import { checkedNoteTicks, applyMidiPerformanceEditsWithResult, insertMidiPerformanceTime, midiTrackPortAt, performanceNotes, type MidiPerformanceEdit, type MidiPerformanceNote } from './midi-performance.js';
import { ScoreError, type MidiPerformanceGroup, type ScoreSourceBinding } from './types.js';

type NoteInput = Omit<Extract<MidiPerformanceEdit, { type: 'insert-note' }>, 'type'>;
interface SourceNote { articulationPort?:number; original?: MidiPerformanceNote; current: NoteInput | undefined; startResidual: Fraction; endResidual: Fraction; structuralStartShift: number; structuralEndShift: number }

/** One gesture resolves exact source identities and validates MIDI pairing at its final state. */
export function createMidiScoreTransaction(backing: MidiPerformanceGroup, inputBindings: ScoreSourceBinding[], document: Document) {
  const groupId=backing.id, partRouted=backing.routing==='part';
  let insertedTime=false;
  const residuals = new Map(endpointResiduals(backing.performance,inputBindings,indexMusicXml(document),backing.endpointResiduals).map(value => [value.sourceId, value]));
  const events = new Map(backing.performance.tracks.flatMap(track => track.events).map(event => [event.id, event]));
  function originalEncoding(note:MidiPerformanceNote) {
    const off=events.get(note.offEventId)!;
    return off.kind==='channel' && off.status>>4===9 ? 'note-on-zero' : 'note-off';
  }
  const sources: SourceNote[] = performanceNotes(backing.performance).map((note): SourceNote => {
    return { original: note, current: { ...note, noteOffEncoding: originalEncoding(note) }, structuralStartShift: 0, structuralEndShift: 0,
      startResidual: new Fraction(residuals.get(note.id)!.startTicks), endResidual: new Fraction(residuals.get(note.id)!.endTicks) };
  });
  const originals = new Map(sources.map(source => [source.original!.id, source]));
  const bindings = new Map(inputBindings.map(({noteId,sourceId}) => {
    const source = originals.get(sourceId);
    if (!source) throw new ScoreError('invalid-edit', 'The bound source MIDI note is missing.');
    return [noteId,source];
  }));
  function route(partId: string) {
    let part = backing.parts.find(value => value.partId === partId);
    if (!part && partRouted) {
      const trackId = `fragment-track-${randomUUID()}`;
      backing.performance.tracks.push({ id: trackId, events: [{ id: `${trackId}-end`, tick: 0, kind: 'meta', metaType: 0x2f, dataBase64: '' }] });
      backing.performance.format = 1;
      part = { partId, trackId, channel: 1 }; backing.parts.push(part);
    }
    return part;
  }
  function newSource(note: { partId: string; midiPitch?: number; at: string; duration: string }, inherit?: SourceNote): SourceNote {
    const part = route(note.partId);
    if (!part) throw new ScoreError('invalid-edit', 'The score part has no destination MIDI track and channel.');
    const ppq = backing.performance.ticksPerQuarterNote;
    const source: SourceNote = { current: { trackId: inherit?.current?.trackId ?? part.trackId, channel: inherit?.current?.channel ?? part.channel, pitch: note.midiPitch!,
      startTick: inherit?.current?.startTick ?? roundTick(new Fraction(note.at).mul(ppq)),
      endTick: inherit?.current?.endTick ?? roundTick(new Fraction(note.at).add(note.duration).mul(ppq)),
      velocity: inherit?.current?.velocity ?? 80, releaseVelocity: inherit?.current?.releaseVelocity ?? 64, ...(inherit?.current?.noteOffEncoding ? { noteOffEncoding: inherit.current.noteOffEncoding } : {}) },
      startResidual: inherit?.startResidual ?? new Fraction(0), endResidual: inherit?.endResidual ?? new Fraction(0), structuralStartShift: 0, structuralEndShift: 0 };
    sources.push(source); return source;
  }
  const operations: SourceOperations<SourceNote> = {
    playback(source) {
      const note=source.current!, ppq=backing.performance.ticksPerQuarterNote;
      const {startTick,endTick}=checkedNoteTicks(note.startTick,note.endTick,ppq);
      const velocity = note.velocity;
      return { groupId, ...(source.original ? {sourceId:source.original.id} : {}), note:{start:new Fraction(startTick,ppq),end:new Fraction(endTick,ppq),velocity:()=>velocity,route:{owner:groupId,track:groupId+':'+note.trackId,port:operations.endpoints(source).port!,channel:note.channel-1}} };
    },
    endpoints(source) {
      const ppq=backing.performance.ticksPerQuarterNote;
      return {startResidual:source.startResidual.div(ppq),endResidual:source.endResidual.div(ppq),releaseVelocity:source.current!.releaseVelocity,
        ...(source.current!.noteOffEncoding ? {encoding:source.current!.noteOffEncoding}:{}),port:source.articulationPort ?? (source.original?.trackId===source.current!.trackId && source.original.startTick===source.current!.startTick ? source.original.port : midiTrackPortAt(backing.performance.tracks.find(track=>track.id===source.current!.trackId)!.events,source.current!.startTick))};
    },
    rearticulate(source,span,endpoints) {
      const ppq=backing.performance.ticksPerQuarterNote;
      source.startResidual=endpoints.startResidual.mul(ppq); source.endResidual=endpoints.endResidual.mul(ppq);
      if(endpoints.releaseVelocity!==undefined) source.current!.releaseVelocity=endpoints.releaseVelocity;
      if(endpoints.encoding) source.current!.noteOffEncoding=endpoints.encoding;
      operations.reshape(source,undefined,span);
      if(endpoints.port!==undefined) source.articulationPort=endpoints.port;
    },
    create: newSource,
    setTarget(source, { partId, pitch }) {
      const part = route(partId);
      if (!part) throw new ScoreError('invalid-edit', 'The score part has no destination MIDI track and channel.');
      if (source.current!.trackId !== part.trackId) delete source.articulationPort;
      source.current = { ...source.current!, pitch, trackId: part.trackId, channel: part.channel };
    },
    reshape(source, _before, after) {
      const ppq = backing.performance.ticksPerQuarterNote;
      const startTick = roundTick(new Fraction(after.start).mul(ppq).add(source.startResidual));
      if (startTick !== source.current!.startTick) delete source.articulationPort;
      source.current = { ...source.current!, startTick,
        endTick: roundTick(new Fraction(after.end).mul(ppq).add(source.endResidual)) };
    },
    remove(source) { source.current = undefined; },
    rebase(source, before, after) {
      const ppq = backing.performance.ticksPerQuarterNote;
      source.startResidual = source.startResidual.add(new Fraction(before.start).sub(after.start).mul(ppq));
      source.endResidual = source.endResidual.add(new Fraction(before.end).sub(after.end).mul(ppq));
    },
    shiftEndpoints(source,delta,before,after,controlsMove=true) {
      const ppq=backing.performance.ticksPerQuarterNote,start=roundTick(new Fraction(delta.start).mul(ppq)),end=roundTick(new Fraction(delta.end).mul(ppq));
      source.current={...source.current!,startTick:source.current!.startTick+start,endTick:source.current!.endTick+end};
      if(controlsMove){source.structuralStartShift += start;source.structuralEndShift += end;}
      source.startResidual=source.startResidual.add(start).add(new Fraction(before.start).sub(after.start).mul(ppq));
      source.endResidual=source.endResidual.add(end).add(new Fraction(before.end).sub(after.end).mul(ppq));
    },
  };
  return sourceBackend(groupId, bindings, operations, (finalBindings) => {
      const edits: MidiPerformanceEdit[] = [], inserted: SourceNote[] = [];
      const identities = new Map<SourceNote, string>();
      for (const source of sources) {
        if (source.original) {
          identities.set(source, source.original.id);
          if (!source.current) edits.push({ type: 'delete-note', id: source.original.id });
          else if (source.articulationPort !== undefined && source.articulationPort !== source.original.port || source.current.releaseVelocity !== source.original.releaseVelocity || source.current.noteOffEncoding !== originalEncoding(source.original) || source.current.pitch !== source.original.pitch || source.current.startTick !== source.original.startTick || source.current.endTick !== source.original.endTick || source.current.trackId !== source.original.trackId || source.current.channel !== source.original.channel) edits.push({ type: 'update-note', id: source.original.id, ...(source.articulationPort!==undefined?{port:source.articulationPort}:{}), ...(source.current.releaseVelocity!==undefined?{releaseVelocity:source.current.releaseVelocity}:{}), ...(source.current.noteOffEncoding?{noteOffEncoding:source.current.noteOffEncoding}:{}), pitch: source.current.pitch, startTick: source.current.startTick, endTick: source.current.endTick, trackId: source.current.trackId, channel: source.current.channel });
        } else if (source.current) { edits.push({ type: 'insert-note', ...source.current, ...(source.articulationPort!==undefined?{port:source.articulationPort}:{}) }); inserted.push(source); }
      }
      const result = applyMidiPerformanceEditsWithResult(backing.performance, edits, insertedTime ? {
        originalNotes: sources.flatMap(source => source.original ? [{ ...source.original, startTick: source.original.startTick + source.structuralStartShift, endTick: source.original.endTick + source.structuralEndShift }] : []),
      } : undefined);
      inserted.forEach((source, index) => identities.set(source, result.insertedNoteIds[index]!));
      const finalResiduals = new Map(sources.filter(source => source.current).map(source => [identities.get(source)!, { sourceId: identities.get(source)!, startTicks: source.startResidual.toFraction(), endTicks: source.endResidual.toFraction() }]));
      return { group: { ...backing, performance: result.state,
        endpointResiduals: performanceNotes(result.state).map(note => finalResiduals.get(note.id)!) },
        bindings: [...finalBindings].map(([noteId, source]) => ({ noteId, source: {groupId, sourceId:identities.get(source)!} })) };
    },effect=>{backing.performance=insertMidiPerformanceTime(backing.performance,effect,[...originals.values()].map(source=>source.original!));insertedTime=true;});
}
