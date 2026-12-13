import Fraction from 'fraction.js';
import { clipNumberFraction, clipRational, clipExtent, clipExtentNumber } from './clip-time.js';
import type { Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { splitMeasureAtCuts } from './measure-structure.js';
import { midiNotationInputs } from './midi.js';
import { completeScorePages } from './projection/complete.js';
import { editableScoreMusicXml } from './projection/musicxml.js';
import type { StaffScoreGrid } from './projection/score.js';
import type { ScoreDocument } from './types.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';

interface PlacedSourceNotation { xml: string; authoredRestTail: boolean }
const cache = new WeakMap<ScoreDocument, PlacedSourceNotation>();
/** Match the importer's actual rest segments before shortening its padded final bar. Source files keep their complete engraving. */
export function placedSourceNotation(score: ScoreDocument): PlacedSourceNotation {
  const cached = cache.get(score);
  if (cached) return cached;
  const result = measureSourceTail(score);
  cache.set(score, result);
  return result;
}

function measureSourceTail(score: ScoreDocument): PlacedSourceNotation {
  const complete = { xml: score.xml, authoredRestTail: false };
  const group = score.groups.length === 1 ? score.groups[0] : undefined;
  if (!group || group.routing || group.kind === 'clip' && group.sourceEnd === undefined) return complete;
  const xml = parseMusicXml(score.xml), index = indexMusicXml(xml), clock = measureTimeline(index);
  const { lanes, end } = (() => {
    if (group.kind === 'midi') {
      const { groups, endTick, timing } = midiNotationInputs(group.performance);
      return { end:new Fraction(endTick,timing.ticksPerQuarterNote), lanes:groups.map((lane, i) => ({
        partId:group.parts.find(p=>p.trackId===lane.trackId && p.channel===lane.channel)?.partId,
        projectionPart:'P'+(i+1),
        notes:lane.notes.map(n=>({ id:n.id, pitch:n.pitch, startTime:n.startTick/timing.ticksPerQuarterNote,duration:(n.endTick-n.startTick)/timing.ticksPerQuarterNote })),
        notationTiming:timing, sourceTrackIndex:lane.sourceTrackIndex,
      })) };
    }
    const origin = clipRational(group.sourceOrigin);
    const tail = clipExtent(group.sourceEnd!);
    return { end:group.sources.reduce((end,note) => {
      const next = clipNumberFraction(note.startTime).sub(origin).add(clipNumberFraction(note.duration));
      return next.compare(end)>0 ? next : end;
    }, tail), lanes:[{
      partId:index.view.parts[0]?.id, projectionPart:'P1',
      notes:group.sources.map(note=>({ id:note.id, pitch:note.pitch,startTime:clipNumberFraction(note.startTime).sub(origin).valueOf(),duration:note.duration })),
    }] };
  })();
  if (end.compare(clock.scoreEnd) >= 0 || index.view.parts.length !== lanes.length) return complete;
  const pads = new Set<string>();
  for (const {partId, projectionPart, notes: notesInLane, ...timing} of lanes) {
    if (!partId) return complete;
    const candidates=new Map<string,IndexedScoreNote[]>();
    for(const note of index.notes.values()) if(note.view.partId===partId && note.view.kind==='rest') {
      // Bar splits retain the importer's rest identity so padding can be verified across any number of written bars.
      const original=note.view.id.replace(/-ls-rebar-[a-f0-9-]{36}$/u,'');
      const family=candidates.get(original)??[];
      family.push(note);candidates.set(original,family);
    }
    for(const [id,family] of candidates) {
      if(!family.some(n=>{
        const m=clock.measureMap.get(JSON.stringify([partId,n.view.measureIndex]))!;
        return clock.at(m,new Fraction(n.view.at)).add(n.view.duration).compare(end)>0;
      }))candidates.delete(id);
    }
    if(!candidates.size)continue;
    const baseline=score.meterProjections?.find(p=>p.partId===partId)?.changes[0];
    const clipTiming=group.kind==='clip' && baseline && baseline.at==='0' ? {notationTiming:{ticksPerQuarterNote:1,timeSignatures:[
      {tick:0,sourceTrackIndex:0,numerator:baseline.numerator,denominatorPower:Math.log2(baseline.denominator)}]}} : {};
    const data = { notes:notesInLane, durationBeats:group.kind==='clip' ? clipExtentNumber(end) : end.valueOf(), ...timing, ...clipTiming };
    for (const grid of ['auto','1/16','1/32','triplet'] as StaffScoreGrid[]) {
      try {
        const pages = [...completeScorePages(data,{grid,view:'staff'})], first=pages[0]!;
        const projection = editableScoreMusicXml({...first,measures:pages.flatMap(page=>page.measures)},{
          title:'',partId:projectionPart,partName:'',sourceIds:notesInLane.map(n=>n.id)});
        const expected = indexMusicXml(parseMusicXml(projection.xml));
        for (const [id,family] of candidates) {
          const native=expected.notes.get(id);
          if(!native || native.view.kind!=='rest')continue;
          if (family.length === 1 && sameProjectedRest(family[0]!, native)) {
            pads.add(id); continue;
          }
          if(!score.meterPlayback)continue;
          let at=new Fraction(native.view.at);
          const valid=family.every(n=>{
            if(!at.equals(n.view.at) || !sameRest(n.element,native.element))return false;
            at=at.add(n.view.duration);return true;
          });
          if(valid && at.equals(new Fraction(native.view.at).add(native.view.duration)))for(const n of family)pads.add(n.view.id);
        }
        if ([...candidates.keys()].every(id=>pads.has(id))) break;
      } catch { /* Source edits can differ from the original display resolution. */ }
    }
  }
  let writtenEnd = end;
  for (const note of index.notes.values()) if (!pads.has(note.view.id)) {
    const measure = clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
    const stop = clock.at(measure,new Fraction(note.view.at)).add(note.view.duration);
    if (note.view.kind === 'rest' && stop.compare(end) > 0) complete.authoredRestTail = true;
    if (stop.compare(writtenEnd) > 0) writtenEnd = stop;
  }
  if (!pads.size || writtenEnd.compare(clock.scoreEnd) >= 0) return complete;
  for (const part of index.view.parts) {
    const bars=index.measures.filter(m=>m.partId===part.id);
    for(const bar of bars.filter(m=>clock.start(m).add(m.span).compare(writtenEnd)>0)) {
      const cut=writtenEnd.sub(clock.start(bar));
      for(const entry of bar.entries) if(entry.node.nodeType===1) {
        const node=entry.node as Element;
        if(node.namespaceURI===bar.element.namespaceURI && (['note','backup'].includes(node.localName!) ||
          node.localName==='attributes' && (entry.before.equals(0) && cut.compare(0)>=0 || childElements(node).every(v=>v.localName==='divisions')))) continue;
        if(entry.before.compare(cut)>=0 || entry.after.compare(cut)>0)return complete;
      }
      if(cut.compare(0)>0) {
        const notes = new Map([...index.notes.values()].map(n=>[n.element,n]));
        splitMeasureAtCuts(()=> 'ls-discarded-tail', xml,bar,[cut],notes,undefined);
        bar.element.parentNode!.removeChild(bar.element.nextSibling!);
        bar.element.setAttribute('implicit','yes');
      } else if(bar.measureIndex>0)bar.element.parentNode!.removeChild(bar.element);
      else {
        for(const element of childElements(bar.element))if(element.localName!=='attributes')bar.element.removeChild(element);
        const attrs=child(bar.element,'attributes');
        if(attrs) for(const time of childElements(attrs,'time')){while(time.firstChild)time.removeChild(time.firstChild);appendElement(time,'senza-misura');}
        bar.element.setAttribute('implicit','yes');
      }
    }
  }
  return { ...complete, xml: serializeMusicXml(xml) };
}


// A declaration at a fractional beat can rescale divisions without changing the rest.
function sameProjectedRest(actual: IndexedScoreNote, expected: IndexedScoreNote) {
  if (actual.view.at !== expected.view.at || actual.view.duration !== expected.view.duration) return false;
  if (actual.element.isEqualNode(expected.element)) return true;
  const copy = actual.element.cloneNode(true) as Element;
  child(copy, 'duration')!.textContent = child(expected.element, 'duration')!.textContent;
  return copy.isEqualNode(expected.element);
}

/** Compare the musical payload after normalizing the fields rewritten by a rhythmic split. */
function sameRest(actual:Element,expected:Element) {
  function normalized(element:Element) {
    const clone=element.cloneNode(true) as Element;
    clone.removeAttribute('id');
    child(clone,'rest')?.removeAttribute('measure');
    for(const field of ['duration','type','dot'])for(const node of childElements(clone,field))clone.removeChild(node);
    return clone;
  }
  return normalized(actual).isEqualNode(normalized(expected));
}
