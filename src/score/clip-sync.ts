import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { clipPlaybackNotes } from './clip-midi-export.js';
import { clipFractionNumber, clipRational } from './clip-time.js';
import { snapshotClipBacking } from './clip-validation.js';
import { sourceBackend, type SourceOperations } from './source-sync.js';
import { type ClipScoreBacking, type ClipScoreSource } from './types.js';

interface SourceCell { current: ClipScoreSource | undefined; startResidual: Fraction; endResidual: Fraction }
export function createClipScoreTransaction(groupId: string, backing: ClipScoreBacking, document: Document) {
  const origin = clipRational(backing.sourceOrigin), residuals = new Map(backing.endpointResiduals.map(value => [value.sourceId, value]));
  const sources: SourceCell[] = backing.sources.map(source => ({ current: { ...source },
    startResidual: clipRational(residuals.get(source.id)!.startBeats), endResidual: clipRational(residuals.get(source.id)!.endBeats) }));
  const byId = new Map(sources.map(source => [source.current!.id, source]));
  const bindings = new Map(backing.bindings.map(binding => [binding.noteId, binding.sourceIds.map(id => byId.get(id)!)]));
  const operations: SourceOperations<SourceCell> = {
    playback(source) {
      const note=clipPlaybackNotes({sourceOrigin:backing.sourceOrigin,sources:[source.current!]})[0];
      return {groupId,sourceId:source.current!.id,note};
    },
    endpoints(source) { return { startResidual:source.startResidual,endResidual:source.endResidual,releaseVelocity:source.current!.releaseVelocity }; },
    rearticulate(source,span,endpoints) {
      source.startResidual=endpoints.startResidual;source.endResidual=endpoints.endResidual;
      if (endpoints.releaseVelocity!==undefined) source.current!.releaseVelocity=endpoints.releaseVelocity;
      else delete source.current!.releaseVelocity;
      operations.reshape(source,undefined,span);
    },
    create(note, inherit) {
      const current: ClipScoreSource = inherit?.current ? { ...inherit.current } : {
        id: '', pitch: note.midiPitch!, startTime: clipFractionNumber(new Fraction(note.at).add(origin)),
        duration: clipFractionNumber(new Fraction(note.duration)), velocity: 80, releaseVelocity: 64,
      };
      current.id = `clip-note-${randomUUID()}`; current.pitch = note.midiPitch!; delete current.selected;
      const source: SourceCell = { current, startResidual: inherit?.startResidual ?? new Fraction(0), endResidual: inherit?.endResidual ?? new Fraction(0) };
      sources.push(source); return source;
    },
    setTarget(source, { pitch }) {
      source.current = { ...source.current!, pitch };
    },
    reshape(source, before, after) {
      const start = new Fraction(after.start).add(origin).add(source.startResidual), end = new Fraction(after.end).add(origin).add(source.endResidual);
      const startChanged = !before || !new Fraction(before.start).equals(after.start);
      source.current = { ...source.current!, ...(startChanged ? { startTime: clipFractionNumber(start) } : {}), duration: clipFractionNumber(end.sub(start)) };
    },
    remove(source) { source.current = undefined; },
    rebase(source, before, after) {
      source.startResidual = source.startResidual.add(new Fraction(before.start).sub(after.start));
      source.endResidual = source.endResidual.add(new Fraction(before.end).sub(after.end));
    },
    shiftEndpoints(source,delta,before,after) {
      const old=source.current!,start=new Fraction(before.start).add(origin).add(source.startResidual).add(delta.start),end=new Fraction(before.end).add(origin).add(source.endResidual).add(delta.end);
      source.current={...old,startTime:clipFractionNumber(start),duration:clipFractionNumber(end.sub(start))};
      source.startResidual=source.startResidual.add(delta.start).add(new Fraction(before.start).sub(after.start));
      source.endResidual=source.endResidual.add(delta.end).add(new Fraction(before.end).sub(after.end));
    },
  };
  return sourceBackend(groupId, bindings, operations, (finalBindings): ClipScoreBacking => {
      return snapshotClipBacking({ ...backing, sources: sources.flatMap(source => source.current ? [source.current] : []),
        bindings: [...finalBindings].map(([noteId, sources]) => ({ noteId, sourceIds: sources.map(source => source.current!.id) })),
        endpointResiduals: sources.flatMap(source => source.current ? [{ sourceId: source.current.id, startBeats: source.startResidual.toFraction(), endBeats: source.endResidual.toFraction() }] : []) }, indexMusicXml(document), true);
    });
}
