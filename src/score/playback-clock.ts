import Fraction from 'fraction.js';
import { ScoreError } from './types.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { playbackPasses } from './global-controls.js';
import type { indexMusicXml } from './index.js';
import type { MeasureTimeline } from './measure-timeline.js';

/** State before a nonsequential occurrence uses the last applicable map for each key. */
export function restoredPlaybackMaps<T extends { at: Fraction; key: string; pass?: number[] | undefined;intervalIndex?:number }>(maps: readonly T[], start: Fraction, pass: number,intervalIndex=0): Map<string, T> {
  const restored = new Map<string, T>();
  for (const map of maps) if ((map.at.compare(start)<0||map.at.equals(start)&&(map.intervalIndex??0)<intervalIndex) && (!map.pass || map.pass.includes(pass))) restored.set(map.key, map);
  return restored;
}

/** Coalesce adjacent physical intervals so a continuing note retains its single onset. */
export function playbackRuns(itinerary: readonly { intervalIndex: number; pass: number }[], intervals: MeasureTimeline['intervals']) {
  const runs: { start: Fraction; end: Fraction; cursor: Fraction; pass: number; firstInterval:number; lastInterval:number }[] = [];
  let cursor = new Fraction(0);
  for (const occurrence of itinerary) {
    const {start,end}=intervals[occurrence.intervalIndex]!;
    const last=runs.at(-1);
    if(last&&last.lastInterval+1===occurrence.intervalIndex&&last.end.equals(start)&&last.pass===occurrence.pass){last.end=end;last.lastInterval=occurrence.intervalIndex;}
    else runs.push({start,end,cursor,pass:occurrence.pass,firstInterval:occurrence.intervalIndex,lastInterval:occurrence.intervalIndex});
    cursor=cursor.add(end.sub(start));
  }
  return runs;
}

/** Each original event is visited once per continuous traversal, including zero-time grace anchors. */
export function playbackNoteOccurrences(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline, itinerary: readonly { intervalIndex: number; pass: number }[]) {
  const ordinals=new Map<string,number>(),notes=[...index.notes.values()];let count=0;
  const runs=playbackRuns(itinerary,clock.intervals);
  return runs.flatMap((run,runIndex)=>notes.flatMap(source=>{
    const only=playbackPasses(source.element.getAttribute('time-only'));if(only&&!only.includes(run.pass))return [];
    const measure=clock.measureMap.get(JSON.stringify([source.view.partId,source.view.measureIndex]))!;
    const at=clock.at(measure,new Fraction(source.view.at)),end=at.add(source.view.duration);
    const owner=clock.intervalAt(measure,at)!;
    if(source.view.grace ? owner<run.firstInterval||owner>run.lastInterval : end.compare(run.start)<=0||at.compare(run.end)>=0)return [];
    if(++count>MAX_STANDARD_MIDI_EVENTS)throw new ScoreError('unsupported-musicxml','Expanded score exceeds the MIDI event processing budget.');
    const ordinal=ordinals.get(source.view.id)??0;ordinals.set(source.view.id,ordinal+1);
    return [{source,start:run.cursor.add((at.compare(run.start)<0?run.start:at).sub(run.start)),end:run.cursor.add((end.compare(run.end)>0?run.end:end).sub(run.start)),part:source.view.partId,pass:run.pass,ordinal,runIndex}];
  }));
}
