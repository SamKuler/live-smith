import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError } from './types.js';
import { importedPerformance } from './performance-groups.js';
import { importScoreDocument } from './document.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import { completeScore } from './projection/complete.js';
import { editableScoreMusicXml } from './projection/musicxml.js';
import { DEFAULT_SCORE_METER, type StaffScoreGrid } from './projection/score.js';
import { clipNumberFraction, clipFractionNumber, clipExtentNumber } from './clip-time.js';
import { captureClipNote, clipEndpointResiduals } from './clip-validation.js';
import { throwIfAborted } from '../runtime/host.js';
import type { ClipPerformanceGroup, ClipSourceNote, ScoreDocument, ScoreMeter } from './types.js';
export type { ClipScoreSource, ClipSourceNote } from './types.js';
export interface ImportedClipScore { document: ScoreDocument; group: ClipPerformanceGroup; partId: string; quantized: boolean }

/** Capture each source occurrence before projecting notation; source coordinates remain unchanged. */
export async function importClipScore(notes: readonly ClipSourceNote[], options: {
  title: string; partName?: string; sourceStartBeat?: number; sourceEndBeat?: number; meter?: ScoreMeter; tempo?: number; grid?: StaffScoreGrid; signal?: AbortSignal;
}): Promise<ImportedClipScore> {
  throwIfAborted(options.signal);
  const sources = notes.map((note, index) => ({ id: `clip-note-${index + 1}`, ...captureClipNote(note) }));
  let origin = clipNumberFraction(Math.min(0,options.sourceStartBeat ?? 0)), end = clipNumberFraction(options.sourceEndBeat ?? 0);
  for (const source of sources) {
    const start = clipNumberFraction(source.startTime), stop = start.add(clipNumberFraction(source.duration));
    if (start.compare(origin) < 0) origin = start;
    if (stop.compare(end) > 0) end = stop;
  }
  // Whole source bars preserve the beat phase when notation extends before zero.
  const meter = options.meter ?? { beats: DEFAULT_SCORE_METER.numerator, beatType: DEFAULT_SCORE_METER.denominator };
  const power = Math.log2(meter.beatType);
  if (!Number.isSafeInteger(meter.beats) || meter.beats < 1 || !Number.isInteger(power) || power < 0 || power > 5)
    throw new ScoreError('invalid-edit','Choose a supported Clip time signature.');
  if (options.tempo !== undefined && !(Number.isFinite(options.tempo) && options.tempo > 0))
    throw new ScoreError('invalid-edit','Choose a positive tempo.');
  const length = clipNumberFraction(meter.beats).mul(4).div(meter.beatType);
  origin = origin.div(length).floor().mul(length);
  if (end.compare(origin) < 0) end = origin;
  const originBeat = clipFractionNumber(origin), extent = end.sub(origin);
  // Display arithmetic uses numbers; source endpoints and residuals keep exact fractions.
  const page = await completeScore({ notes: sources.map(source => ({ pitch: source.pitch, startTime: source.startTime - originBeat, duration: source.duration })),
    notationTiming: { ticksPerQuarterNote: 1, timeSignatures: [{ tick:0, sourceTrackIndex:0, numerator:meter.beats, denominatorPower:power }] },
    durationBeats: clipExtentNumber(extent) }, { grid: options.grid ?? 'auto', view: 'staff' }, options.signal);
  const partId = 'P1', projection = editableScoreMusicXml(page, { title: options.title, ...(options.tempo === undefined ? {} : { tempo:options.tempo }), partId, partName: options.partName ?? options.title, sourceIds: sources.map(source => source.id) });
  const score = importScoreDocument(projection.xml);
  const group: ClipPerformanceGroup = { id: 'clip', kind: 'clip', sources, sourceOrigin: origin.toFraction(), sourceEnd: extent.toFraction(),
    endpointResiduals: clipEndpointResiduals(sources, origin.toFraction(), projection.bindings, indexMusicXml(parseMusicXml(score.xml))) };
  throwIfAborted(options.signal);
  const document = snapshotScoreDocument({ ...score, ...importedPerformance(score.xml, group, projection.bindings, [partId]),
    ...(options.meter ? {meterPlayback:'primary-part'} : {}) });
  return { document, group: document.groups.find(item => item.kind === 'clip')!, partId, quantized: page.quantized };
}
