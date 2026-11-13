import Fraction from 'fraction.js';
import { importScoreDocument } from './document.js';
import { indexMusicXml } from './index.js';
import { snapshotScoreDocument } from './snapshot.js';
import { parseMusicXml } from './xml.js';
import { completeScore } from './projection/complete.js';
import { editableScoreMusicXml } from './projection/musicxml.js';
import { DEFAULT_SCORE_METER, type StaffScoreGrid } from './projection/score.js';
import { clipNumberFraction, clipFractionNumber } from './clip-time.js';
import { captureClipNote, clipEndpointResiduals } from './clip-validation.js';
import { throwIfAborted } from '../runtime/host.js';
import type { ClipScoreBacking, ClipSourceNote, ScoreDocument } from './types.js';
export type { ClipScoreBacking, ClipScoreSource, ClipSourceNote } from './types.js';
export interface ImportedClipScore { document: ScoreDocument; clipSource: ClipScoreBacking; quantized: boolean }

/** Capture each source occurrence before projecting notation; source coordinates remain unchanged. */
export async function importClipScore(notes: readonly ClipSourceNote[], options: {
  title: string; partName?: string; sourceEndBeat?: number; grid?: StaffScoreGrid; signal?: AbortSignal;
}): Promise<ImportedClipScore> {
  throwIfAborted(options.signal);
  const sources = notes.map((note, index) => ({ id: `clip-note-${index + 1}`, ...captureClipNote(note) }));
  let origin = new Fraction(0), end = options.sourceEndBeat === undefined ? 0 : clipFractionNumber(clipNumberFraction(options.sourceEndBeat));
  end = Math.max(0, end);
  for (const source of sources) {
    const start = clipNumberFraction(source.startTime), stop = source.startTime + source.duration;
    if (start.compare(origin) < 0) origin = start;
    if (stop > end) end = stop;
  }
  // Whole source bars preserve the beat phase when notation extends before zero.
  origin = origin.div(DEFAULT_SCORE_METER.length).floor().mul(DEFAULT_SCORE_METER.length);
  const originBeat = clipFractionNumber(origin);
  // Display arithmetic uses numbers; source endpoints and residuals keep exact fractions.
  const page = await completeScore({ notes: sources.map(source => ({ pitch: source.pitch, startTime: source.startTime - originBeat, duration: source.duration })),
    durationBeats: end - originBeat }, { grid: options.grid ?? 'auto', view: 'staff' }, options.signal);
  const partId = 'P1', projection = editableScoreMusicXml(page, { title: options.title, partId, partName: options.partName ?? options.title, sourceIds: sources.map(source => source.id) });
  const score = importScoreDocument(projection.xml);
  const base = { sources, bindings: projection.bindings, partId, sourceOrigin: origin.toFraction() };
  const clipSource: ClipScoreBacking = { ...base, endpointResiduals: clipEndpointResiduals(base, indexMusicXml(parseMusicXml(score.xml))) };
  throwIfAborted(options.signal);
  const document = snapshotScoreDocument({ ...score, clipSource });
  return { document, clipSource: document.clipSource!, quantized: page.quantized };
}
