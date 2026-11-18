import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { clipNumberFraction, clipFractionNumber, clipRational, clipExtent } from './clip-time.js';
import { sourceSpans } from './source-spans.js';
import { ScoreError, type ClipScoreBacking, type ClipSourceNote } from './types.js';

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

export function clipEndpointResiduals(backing: Omit<ClipScoreBacking, 'endpointResiduals'>, index: ReturnType<typeof indexMusicXml>): ClipScoreBacking['endpointResiduals'] {
  const spans = sourceSpans(backing.bindings, index), origin = clipRational(backing.sourceOrigin);
  return backing.sources.map(source => {
    const span = spans.get(source.id); if (!span) invalid();
    const start = clipNumberFraction(source.startTime), end = start.add(clipNumberFraction(source.duration));
    return { sourceId: source.id, startBeats: clipRational(start.sub(origin).sub(span.start)).toFraction(), endBeats: clipRational(end.sub(origin).sub(span.end)).toFraction() };
  });
}

export function snapshotClipBacking(value: unknown, index: ReturnType<typeof indexMusicXml>, sparse = false): ClipScoreBacking {
  const raw = object(value);
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.bindings) || !Array.isArray(raw.endpointResiduals) || typeof raw.sourceOrigin !== 'string' ||
      typeof raw.partId !== 'string' || (!sparse && (index.view.parts.length !== 1 || index.view.parts[0]!.id !== raw.partId))) invalid();
  const origin = clipRational(raw.sourceOrigin);
  if (origin.compare(0) > 0) invalid();
  if (raw.sourceEnd !== undefined && typeof raw.sourceEnd !== 'string') invalid();
  const end = raw.sourceEnd === undefined ? undefined : clipExtent(raw.sourceEnd);
  if (end && end.compare(0) < 0) invalid();
  const sources: ClipScoreBacking['sources'] = [], sourceIds = new Set<string>();
  for (const value of raw.sources) {
    const source = object(value);
    if (typeof source.id !== 'string' || !source.id.length || sourceIds.has(source.id)) invalid();
    sourceIds.add(source.id); sources.push({ id: source.id, ...captureClipNote(source) });
  }
  const sourceMap = new Map(sources.map(source => [source.id, source]));
  const bindings: ClipScoreBacking['bindings'] = [], boundIds = new Set<string>(), referenced = new Set<string>();
  for (const value of raw.bindings) {
    const binding = object(value);
    if (typeof binding.noteId !== 'string' || boundIds.has(binding.noteId) || !Array.isArray(binding.sourceIds)) invalid();
    const note = index.notes.get(binding.noteId)?.view;
    if (!note || (!sparse && note.partId !== raw.partId) || (note.kind === 'pitched' ? binding.sourceIds.length !== 1 : binding.sourceIds.length !== 0)) invalid();
    const ids: string[] = [];
    for (const id of binding.sourceIds) {
      if (typeof id !== 'string' || !sourceMap.has(id) || sourceMap.get(id)!.pitch !== note.midiPitch) invalid();
      ids.push(id); referenced.add(id);
    }
    boundIds.add(binding.noteId); bindings.push({ noteId: binding.noteId, sourceIds: ids });
  }
  if ((!sparse && boundIds.size !== index.notes.size) || referenced.size !== sources.length) invalid();
  const spans = sourceSpans(bindings, index), residuals = new Map<string, ClipScoreBacking['endpointResiduals'][number]>();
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
  return { sources, bindings, partId: raw.partId, sourceOrigin: origin.toFraction(), ...(end ? { sourceEnd: end.toFraction() } : {}), endpointResiduals: [...residuals.values()] };
}
