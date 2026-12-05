import { occurrenceVisits } from './occurrence-playback.js';
import { Buffer } from 'node:buffer';
import type Fraction from 'fraction.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { performanceTempoBpm, projectProjectPerformance, projectScorePerformance } from './midi-export-mixed.js';
import type { ScorePlaybackOptions } from './midi-export.js';
import { clipPlaybackExpression, type ClipPlaybackExpression } from './clip-midi-export.js';
import { laneDisplayPrefix } from './project-notation.js';
import type { ScoreOwnerDocument } from './project.js';
import { comparePlaybackEvents, type PlaybackNoteOrigin } from './source-playback.js';
import { ScoreError } from './types.js';

export interface PerformanceOrigin extends PlaybackNoteOrigin {
  /** Final endpoints after traversal, expression, recording residuals and project placement. */
  performed: { start: Fraction; end: Fraction; traversal: number };
  sourceId?: string;
  visitId?: string;
  partId: string;
}
export interface ScorePerformanceNote extends ClipPlaybackExpression {
  id: string;
  partId: string;
  pitch: number;
  start: Fraction;
  end: Fraction;
  velocity: number;
  releaseVelocity: number;
}
export interface ScoreNotePerformance { notes: ScorePerformanceNote[]; end: Fraction; initialTempo?: number }

const performanceIdPrefix = 'ls-score-performance-v1:';

export function scorePerformanceIdentity(id: string): {groupId:string; noteId:string} | undefined {
  if (!id.startsWith(performanceIdPrefix)) return;
  try {
    const [groupId,noteId] = JSON.parse(Buffer.from(id.slice(performanceIdPrefix.length),'base64url').toString('utf8'));
    if (typeof groupId === 'string' && typeof noteId === 'string') return {groupId,noteId};
  } catch { return; }
}

/** Project Live Clip rows, including muted captures, for selected parts on the whole score's clock. */
export async function projectScoreNotes(document: ScoreOwnerDocument, options: Pick<ScorePlaybackOptions, 'signal' | 'parts' | 'partSelections'> & { origins?: Map<string, PerformanceOrigin> } = {}): Promise<ScoreNotePerformance> {
  throwIfAborted(options.signal);
  const playback = {...options,readbackOrigins:options.origins!==undefined};
  const performance = document.version===3 ? await projectProjectPerformance(document,playback,true) : await projectScorePerformance(document,playback,'notes');
  const lanes = document.version===3 ? new Map(Array.from(occurrenceVisits(document.occurrences),visit=>[visit.id,visit])) : undefined;
  const notes:ScorePerformanceNote[] = [];
  const ordered = performance.tracks.flatMap(track => track.notes).sort((a, b) => comparePlaybackEvents(a.on, b.on));
  for (const [index, note] of ordered.entries()) {
    if (index % 256 === 0) await yieldToHost(options.signal);
    if(note.on.event.kind!=='channel' || note.off.event.kind!=='channel') continue;
    const visit=lanes?.get(note.placement!);
    const lane=visit && laneDisplayPrefix(visit.laneId??visit.id);
    if(lanes && lane===undefined) throw new ScoreError('unsupported-musicxml','A played note has no visible score part.');
    const id=performanceIdPrefix+Buffer.from(JSON.stringify([note.groupId,note.sourceId,note.occurrence??0]),'utf8').toString('base64url');
    if (options.origins && note.origin) options.origins.set(id, {
      ...note.origin, performed:{start:note.on.at,end:note.off.at,traversal:note.on.traversal}, partId:note.partId, complete:note.origin.complete && !note.clipped,
      ...(visit ? {sourceId:visit.sourceId,visitId:visit.id} : {}),
    });
    notes.push({ id,
      partId:(lane??'')+note.partId,pitch:note.on.event.data[0]!,start:note.on.at,end:note.off.at,velocity:note.on.event.data[1]!,releaseVelocity:note.releaseVelocity,
      ...clipPlaybackExpression(note),
    });
  }
  const initial=performance.tracks.flatMap(track=>track.events.filter(point=>point.at.compare(0)<=0 && point.event.kind==='meta' && point.event.metaType===0x51)).sort(comparePlaybackEvents).at(-1)?.event;
  const initialTempo=initial?.kind==='meta' ? performanceTempoBpm(Buffer.from(initial.dataBase64,'base64').readUIntBE(0,3)) : 120;
  return {notes,end:performance.end,initialTempo};
}
