import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import type { MeasureSegment } from './measure-structure.js';
import { measureTimeline } from './measure-timeline.js';
import { writtenNoteBeat } from './section-note-beats.js';

/** Output intervals in one original member's relocated coordinates. */
interface WrittenMember {
  id: string;
  offset: Fraction;
  duration: Fraction;
}
export type RetainedNotes = Map<string,{scale: Fraction; pieces: WrittenMember[]}>;
export type RetainedNotesObserver = (notes: RetainedNotes) => void;

export function retainedMember(rewrite:RetainedNotes,id:string,offset:Fraction) {
  const retained=rewrite.get(id);
  if(!retained) return {id,offset};
  const at=offset.mul(retained.scale);
  const piece=retained.pieces.find(p=>at.compare(p.offset)>=0 && at.compare(p.offset.add(p.duration))<0);
  return piece && {id:piece.id,offset:at.sub(piece.offset)};
}

export function retainWrittenMember(notes: RetainedNotes, originalId: string, piece: WrittenMember, scale: Fraction) {
  const members = notes.get(originalId);
  if (members) members.pieces.push(piece);
  else notes.set(originalId,{scale,pieces:[piece]});
}

/** A single rebar can cut a continuation produced by an earlier cut in the same operation. */
export function measureMemberChanges(segments: readonly MeasureSegment[], index: ReturnType<typeof indexMusicXml>) {
  const roots = new Map<string,string>(), retained: RetainedNotes = new Map();
  const clock = measureTimeline(index), one = new Fraction(1);
  for (const {originalId,noteId} of segments) {
    const root = roots.get(originalId) ?? originalId;
    roots.set(noteId,root);
    const original = index.notes.get(root)!, child = index.notes.get(noteId)!;
    if (!retained.has(root))
      retainWrittenMember(retained,root,{id:root,offset:new Fraction(0),duration:new Fraction(original.view.duration)},one);
    retainWrittenMember(retained,root,{id:noteId,offset:writtenNoteBeat(clock,child).sub(writtenNoteBeat(clock,original)),
      duration:new Fraction(child.view.duration)},one);
  }
  return retained;
}
