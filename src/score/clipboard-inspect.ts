import { prepareCuePaste, type ScorePasteCue } from './clipboard-cue.js';
import { parseScoreInsertion } from './commands.js';
import { transformTargetTime } from './event-transform-plan.js';
import { parseScoreClipboard } from './clipboard-validation.js';
import { clipboardSourceDocument } from './clipboard-source.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml } from './xml.js';
import type { LayoutScope } from './layout-edit-scope.js';
import { prepareClipboardLanes } from './clipboard-declarations.js';
import { ScoreError, type ScoreDocument, type ScorePasteTarget } from './types.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';

export interface ScoreClipboardInspection { anchorLane: string; cue?: { label: string; voice: string; source?: { sourceId: string; position: import('./types.js').ScorePosition } }; lanes: { id: string; partName: string; voice: string; staff: number; instrumentIds?: readonly string[]; instrumentRequired?: boolean }[] }

export function inspectScoreClipboard(document: ScoreDocument, text: string, target: ScorePasteTarget, lanes?: readonly ClipboardLaneMapping[], cue?: ScorePasteCue, layout?: LayoutScope): ScoreClipboardInspection {
  const fail = (): never => { throw new ScoreError('invalid-edit', 'Choose a valid clipboard destination.'); };
  const fragment = parseScoreClipboard(text), source = clipboardSourceDocument(fragment), xml = parseMusicXml(document.xml), index = indexMusicXml(xml);
  if (!target || typeof target.partId !== 'string' || typeof target.voice !== 'string' || !target.voice.trim() || !Number.isSafeInteger(target.staff) || target.staff < 1 || !index.view.parts.some(part => part.id === target.partId)) return fail();
  if(target.insertion!==undefined)parseScoreInsertion(target.insertion);
  try { transformTargetTime(index,target); } catch { return fail(); }
  if (lanes !== undefined && !Array.isArray(lanes)) return fail();
  if (cue !== undefined) {
    const plan = prepareCuePaste(xml, fragment, source, target, cue, lanes !== undefined, index);
    return { anchorLane: plan.lane.id, lanes: [{ id: plan.lane.id, partName: plan.partName, voice: plan.lane.voice,
      staff: plan.lane.staff, ...(plan.instrumentRequired && {instrumentIds:plan.instruments}), instrumentRequired: plan.instrumentRequired }], cue: { label: plan.label, voice: plan.mapping.to.voice } };
  }
  const mappings = new Map<string, ClipboardLaneMapping['to']>();
  for (const mapping of lanes ?? []) {
    if (!mapping || typeof mapping.lane !== 'string' || !fragment.lanes.some(lane => lane.id === mapping.lane) || mappings.has(mapping.lane) || !mapping.to || typeof mapping.to.partId !== 'string' || typeof mapping.to.voice !== 'string' || !mapping.to.voice.trim() || !Number.isSafeInteger(mapping.to.staff) || mapping.to.staff < 1 || mapping.to.instrumentId !== undefined && typeof mapping.to.instrumentId !== 'string' || !index.view.parts.some(part => part.id === mapping.to.partId)) return fail();
    mappings.set(mapping.lane, mapping.to);
  }
  const completed = fragment.lanes.flatMap(lane => {
    const to = mappings.get(lane.id) ?? (fragment.lanes.length === 1 ? target : undefined);
    return to ? [{ lane: lane.id, to }] : [];
  });
  const { anchorLane, required } = prepareClipboardLanes(xml, fragment, source, completed, target, layout);
  return { anchorLane, lanes: fragment.lanes.map(lane => {
    const base = { id: lane.id, partName: fragment.parts.find(part => part.id === lane.part)!.name, voice: lane.voice, staff: lane.staff };
    const mapping = completed.find(value => value.lane === lane.id);
    const ids = required.get(lane.id);
    return mapping ? { ...base, instrumentRequired: !!ids, ...(ids && {instrumentIds:ids}) } : base;
  }) };
}
