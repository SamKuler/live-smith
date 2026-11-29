import { PASSAGE_NOTATION_BYTES } from '../../../score/passage-preview-limits.js';
import type { PassageNotationPreview, ScorePassagePreview } from '../../../score/passage-preview.js';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
// Clipboard JSON Schema string limits count Unicode code points.
const text = (value: unknown, max: number): value is string => {
  if (typeof value !== 'string') return false;
  let length = 0;
  for (const _character of value) if (++length > max) return false;
  return true;
};
const id = (value: unknown): value is string => text(value, 128) && !!value;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

export function isScorePassagePreview(value: unknown): value is ScorePassagePreview {
  if (!object(value) || !only(value, ['durationBeats','parts','events','notationAvailable']) || (value.notationAvailable!==undefined && value.notationAvailable!==true) || !finite(value.durationBeats) || value.durationBeats <= 0 || value.durationBeats > 300000 ||
    !Array.isArray(value.parts) || !value.parts.length || value.parts.length > 4096 ||
    !Array.isArray(value.events) || !value.events.length || value.events.length > 4096) return false;
  const parts = new Set<string>(), events = new Set<string>();
  for (const part of value.parts) {
    if (!object(part) || !only(part,['id','name']) || !id(part.id) || parts.has(part.id) || !text(part.name,4096)) return false;
    parts.add(part.id);
  }
  const used = new Set<string>();
  for (const event of value.events) {
    if (!object(event) || !only(event,['id','partId','voice','staff','kind','startTime','duration','pitch','instrument']) ||
      !id(event.id) || events.has(event.id) || !id(event.partId) || !parts.has(event.partId) || !id(event.voice) ||
      !Number.isSafeInteger(event.staff) || Number(event.staff) < 1 || Number(event.staff) > 128 ||
      !finite(event.startTime) || event.startTime < 0 || !finite(event.duration) || event.duration <= 0 ||
      event.startTime + event.duration > value.durationBeats + Number.EPSILON * Math.max(1,value.durationBeats) ||
      (event.kind !== 'pitched' && event.kind !== 'unpitched' && event.kind !== 'rest') ||
      (event.pitch !== undefined && !finite(event.pitch)) ||
      (event.kind === 'pitched' && event.pitch === undefined) ||
      (event.kind === 'rest' && (event.pitch !== undefined || event.instrument !== undefined)) ||
      (event.kind === 'unpitched' && event.pitch !== undefined && (!Number.isInteger(event.pitch) || event.pitch < 0 || event.pitch > 127)) ||
      (event.instrument !== undefined && (event.kind !== 'unpitched' || !text(event.instrument,4096)))) return false;
    events.add(event.id); used.add(event.partId);
  }
  return used.size === parts.size;
}

export function isPassageNotationPreview(value:unknown):value is PassageNotationPreview {
  return object(value) && only(value,['view','xml']) && value.view==='notation' && typeof value.xml==='string' && value.xml.length>0 && value.xml.length<=PASSAGE_NOTATION_BYTES && new Blob([value.xml]).size<=PASSAGE_NOTATION_BYTES;
}
