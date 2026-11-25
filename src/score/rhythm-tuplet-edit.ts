import type { Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import type { Change } from './rhythm-edit.js';
import { durationBeats } from './rhythm-time.js';
import { groupBounds, type RhythmTuplet, markedTuplets, timeModificationRatio, tupletRatio, tupletTemplate } from './rhythm-tuplets.js';
import { child } from './xml.js';
import { tiedNotes } from './ties.js';
import { ScoreError, type ScoreTupletEdit } from './types.js';

export function planTupletEdit(document: Document, index: ReturnType<typeof indexMusicXml>, edit: ScoreTupletEdit, sourcePeers?: (id: string)=>readonly string[] | undefined) {
  const groups=markedTuplets(index.notes.values()), group=groups.get(edit.tupletId);
  if (!group) throw new ScoreError('invalid-edit','Choose a tuplet in the current score.');
  if (edit.change.kind==='bracket') return { group, visible:edit.change.visible } as const;
  const {partId,voice,staff,unit,actual:beforeActual,canReshape}=group.view;
  if (!canReshape || !unit) throw new ScoreError('unsupported-musicxml','This tuplet needs complete, unambiguous group boundaries before changing its rhythm.');
  const {start,end:oldStop}=groupBounds(group), oldRatio=group.localRatio!;
  const dissolving=edit.change.kind==='dissolve';
  const {actual,normal}=edit.change.kind==='ratio' ? edit.change : {actual:beforeActual,normal:beforeActual};
  const local=dissolving ? new Fraction(1) : tupletRatio(actual,normal).mul(oldRatio).mul(beforeActual).div(group.view.normal);
  const scale=local.div(oldRatio), oldStep=durationBeats(unit).mul(group.effectiveRatio!), step=oldStep.mul(scale);
  const ancestors=new Set<string>();
  for(let id=group.view.parentId;id;id=groups.get(id)!.view.parentId) ancestors.add(id);
  const parent=group.view.parentId ? groups.get(group.view.parentId)! : undefined;
  const cut=oldStop.add(oldStep.mul(actual-beforeActual));
  if(cut.compare(start)<=0)throw new ScoreError('invalid-edit','Keep a complete sustain when reducing the tuplet count.');
  const end=start.add(cut.sub(start).mul(scale));
  if(parent && end.compare(groupBounds(parent).end)>0)throw new ScoreError('invalid-edit','Keep this duration inside its existing tuplet group.');
  const map=(at:Fraction)=>at.compare(start)<0 || at.compare(oldStop)>0 ? at : start.add(at.sub(start).mul(scale));
  const parentRatio=group.effectiveRatio!.div(oldRatio);
  const rhythm=(ratio:Fraction, active:boolean)=> active ? {start,end,template:tupletTemplate(document,Number(ratio.d),Number(ratio.n),unit)} : undefined;
  const baseRatio=parentRatio.mul(local),tuplet=rhythm(baseRatio,!dissolving || !!parent);
  const parentRhythm=parent && {...groupBounds(parent),template:tupletTemplate(document,Number(parentRatio.d),Number(parentRatio.n),parent.view.unit!)};
  const changes:Change[]=[], retired:IndexedScoreNote[]=[], selected=new Set<string>(), inside=new Set(group.view.noteIds);
  const descendants=new Set<Element>(),nestedMembers=new Set<string>();
  for(const other of groups.values()) if(other!==group && !ancestors.has(other.view.id) && other.notes.some(n=>inside.has(n.view.id))){
    if(groupBounds(other).end.compare(cut)>0)throw new ScoreError('invalid-edit','Keep this duration inside its existing tuplet group.');
    for(const id of other.view.noteIds)nestedMembers.add(id);
    descendants.add(other.start); if(other.stop)descendants.add(other.stop);
  }
  const segmentRhythms=new Map<string,{ratio:Fraction;tuplet?:RhythmTuplet}>();
  for(const note of group.notes) {
    const ratio=timeModificationRatio(child(note.element,'time-modification')).mul(scale);
    const context=rhythm(ratio,!dissolving || !!parent || nestedMembers.has(note.view.id));
    segmentRhythms.set(note.view.id,{ratio,...(context?{tuplet:context}:{})});
  }
  for (const note of group.notes) {
    if (selected.has(note.view.id)) continue;
    const peers=note.view.kind==='rest' ? [note] : [...(sourcePeers?.(note.view.id)?.map(id=>index.notes.get(id)!) ?? tiedNotes(note,index.notes.values()))]
      .sort((a,b)=>new Fraction(a.view.at).compare(b.view.at));
    for(const peer of peers) if(!inside.has(peer.view.id)){
      const time=child(peer.element,'time-modification');
      segmentRhythms.set(peer.view.id,{ratio:timeModificationRatio(time),...(time?{tuplet:{start:new Fraction(peer.view.at),end:new Fraction(peer.view.at).add(peer.view.duration),template:time}}:{})});
    }
    for (const peer of peers) selected.add(peer.view.id);
    const left=new Fraction(peers[0]!.view.at), right=new Fraction(peers.at(-1)!.view.at).add(peers.at(-1)!.view.duration);
    if (left.compare(cut)>=0) {
      if (note.view.kind!=='rest') throw new ScoreError('invalid-edit','Remove filled ending slots before reducing the tuplet count.');
      retired.push(note); continue;
    }
    if(peers.some((peer,i)=>i>0 && map(new Fraction(peer.view.at)).compare(map(new Fraction(peers[i-1]!.view.at)))<=0) || map(right).compare(map(new Fraction(peers.at(-1)!.view.at)))<=0)
      throw new ScoreError('invalid-edit','Keep a complete sustain when reducing the tuplet count.');
    if (cut.compare(oldStop)<0 && right.compare(cut)>0) throw new ScoreError('invalid-edit','Keep a complete sustain when reducing the tuplet count.');
    const {ratio,tuplet:memberRhythm}=segmentRhythms.get(peers[0]!.view.id)!;
    changes.push({ originals:peers, before:{start:left,end:right}, after:{start:map(left),end:map(right)},
      source:'retain',partId,voice,staff:note.view.staff,kind:note.view.kind,ratio,retime:map, ...(memberRhythm ? {tuplet:memberRhythm} : {}) });
  }
  for (let slot=beforeActual;slot<actual;slot++) {
    const left=map(oldStop).add(step.mul(slot-beforeActual)), right=left.add(step);
    changes.push({originals:[],after:{start:left,end:right},source:'create',partId,voice,staff,kind:'rest',written:unit,ratio:baseRatio,...(tuplet ? {tuplet} : {})});
  }
  return {group, staves:new Set(group.notes.map(n=>n.view.staff)), changes, retired, selected, start, oldStop, end, tuplet, actual, normal, dissolving, ancestors, parentRhythm, descendants, segmentRhythms, map} as const;
}
