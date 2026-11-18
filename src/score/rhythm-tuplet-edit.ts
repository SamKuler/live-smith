import type { Document } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import type { Change } from './rhythm-edit.js';
import { durationBeats } from './rhythm-time.js';
import { markedTuplets, tupletRatio, tupletTemplate } from './rhythm-tuplets.js';
import { tiedNotes } from './ties.js';
import { ScoreError, type ScoreTupletEdit } from './types.js';

export function planTupletEdit(document: Document, index: ReturnType<typeof indexMusicXml>, edit: ScoreTupletEdit, sourcePeers?: (id: string)=>readonly string[] | undefined) {
  const group=markedTuplets(index.notes.values()).get(edit.tupletId);
  if (!group) throw new ScoreError('invalid-edit','Choose a tuplet in the current score.');
  if (edit.change.kind==='bracket') return { group, visible:edit.change.visible } as const;
  const {partId,voice,staff,unit,actual:beforeActual,normal:beforeNormal,canReshape}=group.view;
  if (!canReshape) throw new ScoreError('unsupported-musicxml','This tuplet needs one measure of complete, equal written slots before changing its ratio.');
  const start=new Fraction(group.notes[0]!.view.at), oldRatio=new Fraction(beforeNormal,beforeActual), length=durationBeats(unit!);
  const dissolving=edit.change.kind==='dissolve';
  const {actual,normal}=edit.change.kind==='ratio' ? edit.change : {actual:beforeActual,normal:beforeActual};
  const ratio=dissolving ? new Fraction(1) : tupletRatio(actual,normal);
  const oldStop=start.add(length.mul(beforeNormal)), end=start.add(length.mul(normal));
  const measure=index.measures.find(m=>m.partId===partId&&m.measureIndex===group.notes[0]!.view.measureIndex)!;
  if (end.compare(measure.start.add(measure.span))>0) throw new ScoreError('invalid-edit','The changed tuplet needs more room in its measure.');
  const tuplet=dissolving ? undefined : {start,end,template:tupletTemplate(document,actual,normal,unit!)};
  const changes:Change[]=[], retired:IndexedScoreNote[]=[], selected=new Set<string>(), inside=new Set(group.view.noteIds);
  const scale=ratio.div(oldRatio), cut=start.add(length.mul(actual).mul(oldRatio));
  const map=(at:Fraction)=>start.add(at.sub(start).mul(scale));
  for (const note of group.notes) {
    if (selected.has(note.view.id)) continue;
    const peers=note.view.kind==='rest' ? [note] : [...(sourcePeers?.(note.view.id)?.map(id=>index.notes.get(id)!) ?? tiedNotes(note,index.notes.values()))]
      .sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
    if (peers.some(peer=>!inside.has(peer.view.id))) throw new ScoreError('invalid-edit','A sustain crossing the tuplet boundary needs independent rhythm editing.');
    for (const peer of peers) selected.add(peer.view.id);
    const left=new Fraction(note.view.at), right=new Fraction(peers.at(-1)!.view.at).add(peers.at(-1)!.view.duration);
    if (left.compare(cut)>=0) {
      if (note.view.kind!=='rest') throw new ScoreError('invalid-edit','Remove filled ending slots before reducing the tuplet count.');
      retired.push(note); continue;
    }
    if (right.compare(cut)>0) throw new ScoreError('invalid-edit','Keep a complete sustain when reducing the tuplet count.');
    changes.push({ originals:peers, before:{start:left,end:right}, after:{start:map(left),end:map(right)},
      source:'retain',partId,voice,staff,kind:note.view.kind,ratio,retime:{origin:start,scale}, ...(peers.length===1 ? {written:unit!} : {}), ...(tuplet ? {tuplet} : {}) });
  }
  for (let slot=beforeActual;slot<actual;slot++) {
    const left=start.add(length.mul(ratio).mul(slot)), right=left.add(length.mul(ratio));
    changes.push({originals:[],after:{start:left,end:right},source:'create',partId,voice,staff,kind:'rest',written:unit!,ratio,...(tuplet ? {tuplet} : {})});
  }
  return { group, changes, retired, selected, start, oldStop, end, tuplet, actual, normal } as const;
}
