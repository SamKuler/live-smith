import Fraction from 'fraction.js';
import type { SharedNoteSpan } from './event-transform-plan.js';
import { contextAt, midiToPitch, type IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { spellPitchInKey } from './key-notation.js';
import { pitchFraction, soundingPitchFraction } from './pitch-arithmetic.js';
import { preserveOverwriteReferences } from './overwrite-entry.js';
import { scoreEditorialElement } from './score-xml-structure.js';
import { bookmarkTarget, captureBookmarkTargets } from './xml-bookmarks.js';
import { ScoreError, type ClipSourceNote, type ScoreEdit } from './types.js';
import type { beginLeafScoreEdits } from './leaf-transaction.js';
import type { RoutedInsert } from './rhythm-edit.js';
import type { Attr, Element, Node } from '@xmldom/xmldom';

type Transaction = ReturnType<typeof beginLeafScoreEdits>;
export interface PublishedAddition {
  observed: ClipSourceNote;
  partId: string;
  span: SharedNoteSpan;
  anchors: readonly {id:string;members:readonly string[]}[];
}

function lostMarking(): never {
  throw new ScoreError('invalid-edit','This note edit would remove score text or another marking. Edit the score or capture the Clip as a new score.');
}

/** Preserve independent notation through structural editing, including consumed rests. */
export function preservePublishedStructure<T>(transaction:Transaction, mutate:()=>T, removedMembers:ReadonlySet<string>) {
  const {document,index}=transaction.readNotation(), root=document.documentElement!;
  const bookmarks=captureBookmarkTargets(root);
  const verifyReferences=preserveOverwriteReferences(document);
  const {annotations,directions,endpoints}=index.annotations;
  const preserved=[...directions,...[...annotations,...endpoints].filter(entry=>{
    if (entry.view.kind==='tie' || entry.view.kind==='endpoint' && entry.view.spanKind==='tie') return false;
    if (!entry.note || !removedMembers.has(entry.note.view.id)) return true;
    return entry.view.kind==='lyric' || entry.view.kind==='endpoint';
  })];
  const authored:Node[]=[];
  for (const {view,element:note} of index.notes.values()) {
    if (view.kind!=='rest' && !removedMembers.has(view.id)) continue;
    const pending:Node[]=[note];
    while (pending.length) {
      const node=pending.pop()!;
      if (node.nodeType===7 || node.nodeType===8) authored.push(node);
      if (node.nodeType===1) {
        const element=node as Element;
        if (element.namespaceURI!==note.namespaceURI || scoreEditorialElement(element,note)) authored.push(element);
        for (const attr of Array.from(element.attributes)) if (attr.namespaceURI) authored.push(attr);
      }
      for (let nested=node.firstChild;nested;nested=nested.nextSibling) pending.push(nested);
    }
  }
  const result=mutate();
  for (const [bookmark,target] of bookmarks.targets) {
    if (!root.contains(bookmark) || !root.contains(target)) lostMarking();
  }
  bookmarks.restore();
  for (const [bookmark,target] of bookmarks.targets) if (bookmarkTarget(bookmark)!==target) lostMarking();
  verifyReferences();
  const after=transaction.readNotation().index.annotations;
  const attached=new Map([...after.annotations,...after.directions,...after.endpoints].map(entry=>[entry.element,entry.view]));
  for (const {element,view} of preserved) {
    const current=attached.get(element);
    if (!current || 'kind' in view && view.kind==='grace' && (!('kind' in current) || current.kind!=='grace' || current.noteId!==view.noteId)) lostMarking();
  }
  if (authored.some(node=>!root.contains(node.nodeType===2 ? (node as Attr).ownerElement : node))) lostMarking();
  return result;
}

function ambiguousVoice(): never {
  throw new ScoreError('invalid-edit','The added Live note needs one unambiguous score staff and voice. Capture the Clip as a new score.');
}

function writtenPitch(pitch:number, transpose:number, key:Parameters<typeof spellPitchInKey>[2]) {
  const written=pitchFraction(pitch).sub(pitchFraction(transpose));
  return spellPitchInKey(written,midiToPitch(Math.max(12,Math.min(127,Math.round(written.valueOf())))),key);
}

function sameSpan(left:SharedNoteSpan,right:SharedNoteSpan) {
  return left.start.equals(right.start) && left.end.equals(right.end);
}

export function insertPublishedNotes(transaction:Transaction, additions:readonly PublishedAddition[]) {
  const created: {partId:string; span:SharedNoteSpan; ids:readonly string[]}[] = [];
  for (const addition of additions) {
    const {partId,span,observed}=addition;
    const {index}=transaction.readNotation(), timeline=measureTimeline(index), at=timeline.locate(partId,span.start);
    const sameEvent = created.filter(value=>value.partId===partId && sameSpan(value.span,span)).map(value=>value.ids[0]!);
    const anchors = [...addition.anchors.map(anchor=>anchor.members),...sameEvent.map(id=>[id])].flatMap(ids=>{
      const notes=ids.flatMap(id=>{
        const note=index.notes.get(id);
        return note?.view.kind==='pitched' && note.view.partId===partId ? [note] : [];
      });
      notes.sort((a,b)=>a.view.measureIndex-b.view.measureIndex || new Fraction(a.view.at).compare(b.view.at));
      return notes.slice(0,1);
    });
    const chordRoots = new Set(anchors.map(note=>JSON.stringify([note.chordLeaderId,note.view.staff,note.view.voice])));
    if (chordRoots.size>1) ambiguousVoice();
    let edit:ScoreEdit;
    if (anchors.length) {
      const anchor = anchors.find(note=>note.view.id===note.chordLeaderId) ?? anchors[0]!;
      const measure = timeline.measureMap.get(JSON.stringify([partId,anchor.view.measureIndex]))!;
      const context=contextAt(measure,span.start.sub(timeline.start(measure)),anchor.view.staff);
      if (anchor.alternate || anchor.view.grace || anchor.view.tab || anchor.clef==='TAB' || anchor.clef==='percussion') ambiguousVoice();
      edit={type:'add-chord-note',noteId:anchor.view.id,input:{kind:'pitched',pitch:writtenPitch(observed.pitch,anchor.transpose,context.key)}};
    } else {
      if (at.kind!=='measure') return ambiguousVoice();
      const context=contextAt(at.measure,at.offset,1);
      if (context.staffCount!==1 || context.alternate || context.clef==='TAB' || context.clef==='percussion') ambiguousVoice();
      const voices=new Set([...index.notes.values()].filter(n=>n.view.partId===partId && n.view.staff===1).map(n=>n.view.voice));
      if (voices.size>1) ambiguousVoice();
      const voice=voices.values().next().value ?? '1';
      const duration=span.end.sub(span.start);
      const insert:RoutedInsert={type:'insert-event',position:{partId,measureIndex:at.measure.measureIndex,offset:at.offset.toFraction(),staff:1,voice},
        exactBeats:duration,duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:writtenPitch(observed.pitch,context.transpose,context.key)}]}};
      edit=insert;
    }
    let ids:readonly string[]=[];
    transaction.applyOne(edit,feedback=>{ids=feedback.selection;});
    created.push({partId,span,ids});
  }
  return created.map(row=>row.ids);
}

export function publishedDeletionPitchMatches(note:IndexedScoreNote, pitch:number) {
  return !note.view.pitch || soundingPitchFraction(note.view.pitch,note.transpose).equals(pitch);
}
