import {scopedCarrierReader} from './layout-selection-directions.js';
import type {ScoreLayoutPartSelection} from './types.js';
import type {SourceEvent} from './midi-export.js';
import type Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { survivingSpans, type OverwriteSpan } from './overwrite-intervals.js';

export interface PlaybackMember { note: IndexedScoreNote; at: Fraction }

/** The exterior members own the recording's actual attack and release, including their offsets. */
export function selectedPlaybackSpans(original: OverwriteSpan, members: readonly {at:Fraction; visible:boolean}[]): OverwriteSpan[] {
  const cuts: OverwriteSpan[] = [];
  for (const [i, member] of members.entries()) {
    if (member.visible) continue;
    cuts.push({start:i === 0 ? original.start : member.at, end:members[i+1]?.at ?? original.end});
  }
  return survivingSpans(original,cuts);
}

export function clipsPlaybackSpan(spans:readonly OverwriteSpan[],start:Fraction,end:Fraction):boolean {
  return spans.length!==1 || !spans[0]!.start.equals(start) || !spans[0]!.end.equals(end);
}

export function playbackControlProjection(index:ReturnType<typeof indexMusicXml>, selections:ScoreLayoutPartSelection[]) {
  const readers=new Map(selections.map(selection=>[selection.partId,scopedCarrierReader(index,selection)]));
  return (source:SourceEvent):SourceEvent|undefined=>{
    const direction=source.element, read=readers.get(source.part);
    if (!read || direction?.localName!=='direction' || source.instrumentPatch ||
        source.event?.type==='setTempo' || source.event?.type==='timeSignature') return source;
    const {retained,systemPedal}=read(direction);
    if (retained) return source;
    if (systemPedal && source.pedal?.controller===64) return {...source,staff:undefined};
    return undefined;
  };
}
