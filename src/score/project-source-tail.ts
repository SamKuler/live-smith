import Fraction from 'fraction.js';
import { clipNumberFraction, clipRational, clipExtent, clipExtentNumber } from './clip-time.js';
import type { Element } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { splitMeasureAtCuts } from './measure-structure.js';
import { midiNotationInputs } from './midi.js';
import { completeScorePages } from './projection/complete.js';
import { editableScoreMusicXml } from './projection/musicxml.js';
import type { StaffScoreGrid } from './projection/score.js';
import type { ScoreDocumentV2 } from './types.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';

interface PlacedSourceNotation { xml: string; authoredRestTail: boolean }
const cache = new WeakMap<ScoreDocumentV2, PlacedSourceNotation>();
/** Match the importer's actual rest segments before shortening its padded final bar. Source files keep their complete engraving. */
export function placedSourceNotation(score: ScoreDocumentV2): PlacedSourceNotation {
  const cached = cache.get(score);
  if (cached) return cached;
  const result = measureSourceTail(score);
  cache.set(score, result);
  return result;
}

function measureSourceTail(score: ScoreDocumentV2): PlacedSourceNotation {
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
    const measures = index.measures.filter(m=>m.partId===partId), last = measures.at(-1)!;
    if (clock.start(last).compare(end)>0) return { ...complete, authoredRestTail: true };
    const notes = [...index.notes.values()].filter(n=>n.view.partId===partId && n.view.measureIndex===last.measureIndex);
    const candidates = notes.filter(n=>n.view.kind==='rest' && clock.at(last,new Fraction(n.view.at)).add(n.view.duration).compare(end)>0);
    if (!candidates.length) continue;
    const data = { notes:notesInLane, durationBeats:group.kind==='clip' ? clipExtentNumber(end) : end.valueOf(), ...timing };
    // Legacy MIDI documents retain the projected note IDs and the original performance, including the selected grid's actual geometry.
    for (const grid of ['auto','1/16','1/32','triplet'] as StaffScoreGrid[]) {
      try {
        const pages = [...completeScorePages(data,{grid,view:'staff'})], first=pages[0]!;
        const projection = editableScoreMusicXml({...first,measures:pages.flatMap(page=>page.measures)},{
          title:'',partId:projectionPart,partName:'',sourceIds:notesInLane.map(n=>n.id)});
        const expected = indexMusicXml(parseMusicXml(projection.xml));
        for (const note of candidates) {
          const native = expected.notes.get(note.view.id);
          if (native && native.view.at===note.view.at && native.element.isEqualNode(note.element)) pads.add(note.view.id);
        }
        if (candidates.every(n=>pads.has(n.view.id))) break;
      } catch { /* A backing can have edits that differ from its original display resolution. */ }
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
    const last = index.measures.filter(m=>m.partId===part.id).at(-1)!, cut = writtenEnd.sub(clock.start(last));
    if (cut.compare(last.span)>=0) continue;
    // Author directions, navigation, meter changes and explicit cursor space carry their own written extent.
    for(const entry of last.entries) if(entry.node.nodeType===1) {
      const node=entry.node as Element;
      if (!['note','backup'].includes(node.localName!) && !(node.localName==='attributes' && entry.before.equals(0)) &&
          (entry.before.compare(cut)>=0 || entry.after.compare(cut)>0)) return complete;
    }
    if (cut.compare(0)>0) {
      const notes = new Map([...index.notes.values()].map(n=>[n.element,n]));
      splitMeasureAtCuts(()=> 'ls-discarded-tail', xml,last,[cut],notes,undefined);
      const discarded = last.element.nextSibling!;
      last.element.parentNode!.removeChild(discarded);
    } else {
      for (const element of childElements(last.element)) if (element.localName!=='attributes') last.element.removeChild(element);
      const attributes=child(last.element,'attributes');
      if(attributes) for(const time of childElements(attributes,'time')) {while(time.firstChild)time.removeChild(time.firstChild);time.appendChild(xml.createElement('senza-misura'));}
    }
    last.element.setAttribute('implicit','yes');
  }
  return { ...complete, xml: serializeMusicXml(xml) };
}
