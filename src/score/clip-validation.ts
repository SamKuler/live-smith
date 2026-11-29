import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { clipNumberFraction, clipFractionNumber, clipRational, clipExtent } from './clip-time.js';
import { sourceSpans } from './source-spans.js';
import { ScoreError, type ClipPerformanceGroup, type ClipSourceNote, type ScoreSourceBinding } from './types.js';

function invalid(): never { throw new ScoreError('invalid-edit', 'The Clip source data or score bindings are invalid.'); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
export function captureClipNote(value: unknown): ClipSourceNote {
  const input = object(value);
  if (!Number.isInteger(input.pitch) || (input.pitch as number) < 0 || (input.pitch as number) > 127 ||
      typeof input.startTime !== 'number' || !Number.isFinite(input.startTime) || typeof input.duration !== 'number' || !Number.isFinite(input.duration) || input.duration <= 0) invalid();
  const note: ClipSourceNote = { pitch: input.pitch as number, startTime: input.startTime, duration: input.duration };
  for (const key of ['velocity', 'probability', 'velocityDeviation', 'releaseVelocity'] as const) {
    const value = input[key]; if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) invalid();
    note[key] = value;
  }
  for (const key of ['muted', 'selected'] as const) {
    const value = input[key]; if (value === undefined) continue;
    if (typeof value !== 'boolean') invalid();
    note[key] = value;
  }
  clipNumberFraction(note.startTime); clipNumberFraction(note.duration);
  return note;
}

export function clipEndpointResiduals(sources: ClipPerformanceGroup['sources'], sourceOrigin: string, bindings: ScoreSourceBinding[], index: ReturnType<typeof indexMusicXml>): ClipPerformanceGroup['endpointResiduals'] {
  const spans = sourceSpans(bindings, index), origin = clipRational(sourceOrigin);
  return sources.map(source => {
    const span = spans.get(source.id); if (!span) invalid();
    const start = clipNumberFraction(source.startTime), end = start.add(clipNumberFraction(source.duration));
    return { sourceId: source.id, startBeats: clipRational(start.sub(origin).sub(span.start)).toFraction(), endBeats: clipRational(end.sub(origin).sub(span.end)).toFraction() };
  });
}

export function snapshotClipGroup(value: unknown, bindings: ScoreSourceBinding[], index: ReturnType<typeof indexMusicXml>, id: string): ClipPerformanceGroup {
  const raw = object(value);
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.endpointResiduals) || typeof raw.sourceOrigin !== 'string') invalid();
  const origin = clipRational(raw.sourceOrigin);
  if (origin.compare(0) > 0) invalid();
  if (raw.sourceEnd !== undefined && typeof raw.sourceEnd !== 'string') invalid();
  const end = raw.sourceEnd === undefined ? undefined : clipExtent(raw.sourceEnd);
  if (end && end.compare(0) < 0) invalid();
  const sources: ClipPerformanceGroup['sources'] = [], sourceIds = new Set<string>();
  for (const value of raw.sources) {
    const source = object(value);
    if (typeof source.id !== 'string' || !source.id.length || sourceIds.has(source.id)) invalid();
    sourceIds.add(source.id); sources.push({ id: source.id, ...captureClipNote(source) });
  }
  const sourceMap = new Map(sources.map(source => [source.id, source]));
  const referenced = new Set<string>();
  for (const {noteId,sourceId} of bindings) {
    const source = sourceMap.get(sourceId);
    if (!source || source.pitch !== index.notes.get(noteId)?.view.midiPitch) invalid();
    referenced.add(sourceId);
  }
  if (referenced.size !== sources.length) invalid();
  const spans = sourceSpans(bindings, index), residuals = new Map<string, ClipPerformanceGroup['endpointResiduals'][number]>();
  for (const value of raw.endpointResiduals) {
    const residual = object(value);
    if (typeof residual.sourceId !== 'string' || residuals.has(residual.sourceId) || !sourceMap.has(residual.sourceId) || typeof residual.startBeats !== 'string' || typeof residual.endBeats !== 'string') invalid();
    const source = sourceMap.get(residual.sourceId)!, span = spans.get(source.id)!;
    const startOffset = clipRational(residual.startBeats), endOffset = clipRational(residual.endBeats);
    const start = new Fraction(span.start).add(origin).add(startOffset), end = new Fraction(span.end).add(origin).add(endOffset);
    if (clipFractionNumber(start) !== source.startTime || clipFractionNumber(end.sub(start)) !== source.duration) invalid();
    residuals.set(source.id, { sourceId: source.id, startBeats: startOffset.toFraction(), endBeats: endOffset.toFraction() });
  }
  if (residuals.size !== sources.length) invalid();
  return { id, kind: 'clip', ...(raw.routing === 'part' ? {routing:'part'} : {}), sources, sourceOrigin: origin.toFraction(), ...(end ? { sourceEnd: end.toFraction() } : {}), endpointResiduals: [...residuals.values()] };
}
