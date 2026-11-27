import { ScoreError } from './types.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { uiMessage } from '../i18n/ui-message.js';
import { playbackLocation } from './playback-diagnostic.js';
import type { MeasureTimeline } from './measure-timeline.js';
import type { TimedEvent } from './midi-export.js';

type PlaybackMap = Pick<TimedEvent, 'at' | 'event' | 'phase' | 'traversal' | 'sourceControl'>;

/** Validate maps after their structural conditions have selected actual occurrences. */
export function* playbackMapChecks(maps: readonly PlaybackMap[], signal?: AbortSignal, clock?: MeasureTimeline): Generator<void> {
  throwIfAborted(signal);
  const positions = new Map<string, { map: PlaybackMap; identity: string }>();
  let work = 0;
  for (const map of maps) {
    const key = JSON.stringify([map.event.type, map.at.toFraction(), map.phase ?? 0, map.traversal ?? 0]), identity = JSON.stringify(map.event);
    const prior = positions.get(key);
    if (prior !== undefined && prior.identity !== identity) {
      if (clock && prior.map.sourceControl && map.sourceControl) {
        const controls = [prior.map.sourceControl, map.sourceControl].sort((a, b) => a.part.localeCompare(b.part) || a.measure - b.measure || a.at.compare(b.at));
        const describe = (control: typeof controls[number]) => {
          const measure = clock.measureMap.get(JSON.stringify([control.part, control.measure]))!;
          return uiMessage('Part {part}, measure {measure}, beat offset {beat}', { ...playbackLocation(measure), beat: control.at.sub(clock.start(measure)).toFraction() });
        };
        throw new ScoreError('unsupported-musicxml', uiMessage('Parts contain conflicting simultaneous tempo or meter changes between {first} and {second}.', { first: describe(controls[0]!), second: describe(controls[1]!) }));
      }
      throw new ScoreError('unsupported-musicxml', 'Parts contain conflicting simultaneous tempo or meter changes.');
    }
    positions.set(key, { map, identity });
    if (++work > 400000) throw new ScoreError('unsupported-musicxml', 'Playback map validation exceeds the 400000-step MIDI processing budget.');
    if (work % 256 === 0) yield;
  }
  throwIfAborted(signal);
}

export async function validatePlaybackMaps(maps: readonly PlaybackMap[], signal?: AbortSignal, clock?: MeasureTimeline): Promise<void> {
  for (const _ of playbackMapChecks(maps, signal, clock)) await yieldToHost(signal);
}
