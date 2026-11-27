export * from './playback-traversal.js';
import { playbackItinerarySteps, type PlaybackItinerary } from './playback-traversal.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { yieldPlayback } from './playback-steps.js';

export function derivePlaybackItinerary(timeline: MeasureTimeline, signal?: AbortSignal): Promise<PlaybackItinerary> {
  return yieldPlayback(playbackItinerarySteps(timeline, signal),signal);
}
