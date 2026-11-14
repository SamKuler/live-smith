import Fraction from 'fraction.js';
import { parseScoreClipboard } from './clipboard-validation.js';
import { clipboardSourceDocument } from './clipboard-source.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import { prepareClipboardDeclarations, clipboardInstrumentRequired } from './clipboard-declarations.js';
import { ScoreError, type ScoreDocument, type ScorePosition } from './types.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';

export interface ScoreClipboardInspection { anchorLane: string; lanes: { id: string; partName: string; voice: string; staff: number; instrumentRequired?: boolean }[] }

export function inspectScoreClipboard(document: ScoreDocument, text: string, target: ScorePosition, lanes?: readonly ClipboardLaneMapping[]): ScoreClipboardInspection {
  const fail = (): never => { throw new ScoreError('invalid-edit', 'Choose a valid clipboard destination.'); };
  const fragment = parseScoreClipboard(text), source = clipboardSourceDocument(fragment), xml = parseMusicXml(document.xml), index = indexMusicXml(xml);
  if (!target || typeof target.partId !== 'string' || typeof target.voice !== 'string' || !target.voice.trim() || !Number.isSafeInteger(target.staff) || target.staff < 1 || !Number.isSafeInteger(target.measureIndex) || typeof target.offset !== 'string' || !index.view.parts.some(part => part.id === target.partId)) return fail();
  try {
    const measures = index.measures.filter(measure => measure.partId === target.partId);
    const measure = measures.find(value => value.measureIndex === target.measureIndex), last = measures.at(-1);
    const offset = new Fraction(target.offset);
    if (!last || offset.compare(0) < 0 || (!measure && (target.measureIndex !== last.measureIndex + 1 || !offset.equals(0))) || measure && offset.compare(measure.span) > 0) return fail();
  } catch { return fail(); }
  if (lanes !== undefined && !Array.isArray(lanes)) return fail();
  const mappings = new Map<string, ClipboardLaneMapping['to']>();
  for (const mapping of lanes ?? []) {
    if (!mapping || typeof mapping.lane !== 'string' || !fragment.lanes.some(lane => lane.id === mapping.lane) || mappings.has(mapping.lane) || !mapping.to || typeof mapping.to.partId !== 'string' || typeof mapping.to.voice !== 'string' || !mapping.to.voice.trim() || !Number.isSafeInteger(mapping.to.staff) || mapping.to.staff < 1 || mapping.to.instrumentId !== undefined && typeof mapping.to.instrumentId !== 'string' || !index.view.parts.some(part => part.id === mapping.to.partId)) return fail();
    mappings.set(mapping.lane, mapping.to);
  }
  const anchor = fragment.events.flatMap(event => event.segments).find(segment => segment.id === fragment.anchor)!;
  if (mappings.has(anchor.lane) && mappings.get(anchor.lane)!.partId !== target.partId) return fail();
  const completed = fragment.lanes.flatMap(lane => {
    const to = mappings.get(lane.id) ?? (fragment.lanes.length === 1 ? target : undefined);
    return to ? [{ lane: lane.id, to }] : [];
  });
  prepareClipboardDeclarations(xml, fragment, source, completed);
  return { anchorLane: anchor.lane, lanes: fragment.lanes.map(lane => {
    const base = { id: lane.id, partName: fragment.parts.find(part => part.id === lane.part)!.name, voice: lane.voice, staff: lane.staff };
    const mapping = completed.find(value => value.lane === lane.id);
    return mapping ? { ...base, instrumentRequired: clipboardInstrumentRequired(xml, fragment, source, mapping) } : base;
  }) };
}
