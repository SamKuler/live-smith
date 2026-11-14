import { ScoreError } from './types.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import type { SourceEvent } from './midi-export.js';
import type { MeasureTimeline } from './measure-timeline.js';

interface MapPosition {
  unconditional: string | undefined;
  identities: Set<string>;
  passes: Map<number, string>;
}
/** One lookup per event and explicit pass; identical maps share one identity
 * instead of accumulating pairwise comparison history. */
export async function validatePlaybackMaps(maps: readonly SourceEvent[], signal?: AbortSignal, timeline?:MeasureTimeline): Promise<void> {
  throwIfAborted(signal);
  const positions = new Map<string, MapPosition>();
  let work = 0;
  const conflict = (): never => { throw new ScoreError('unsupported-musicxml', 'Parts contain conflicting simultaneous tempo or meter changes.'); };
  for (const map of maps) {
    const key = JSON.stringify([map.key, map.at.toFraction(),timeline?.controlPhase(map.at,map.intervalIndex??0)??0]), identity = JSON.stringify(map.event);
    const position = positions.get(key) ?? { unconditional: undefined, identities: new Set<string>(), passes: new Map<number, string>() };
    positions.set(key, position);
    if (map.pass) {
      if (position.unconditional !== undefined && position.unconditional !== identity) conflict();
      for (const pass of map.pass) {
        const prior = position.passes.get(pass);
        if (prior !== undefined && prior !== identity) conflict();
        position.passes.set(pass, identity);
        if (++work > 400000) throw new ScoreError('unsupported-musicxml', 'Playback map validation exceeds the 400000-step MIDI processing budget.');
        if (work % 256 === 0) await yieldToHost(signal);
      }
    } else {
      if (position.identities.size > 1 || position.identities.size === 1 && !position.identities.has(identity)) conflict();
      position.unconditional = identity;
    }
    position.identities.add(identity);
    if (++work > 400000) throw new ScoreError('unsupported-musicxml', 'Playback map validation exceeds the 400000-step MIDI processing budget.');
    if (work % 256 === 0) await yieldToHost(signal);
  }
  throwIfAborted(signal);
}
