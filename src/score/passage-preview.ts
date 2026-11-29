import { parseScoreClipboard } from './clipboard-validation.js';
import { clipboardSourceDocument } from './clipboard-source.js';
import { pitchToMidi } from './pitch-arithmetic.js';
import { rational } from './rhythm-time.js';
import { child, childElements, childText } from './xml.js';
import { midiUnpitchedKey } from './playback-instruments.js';

export type PassagePreviewMode = 'piano-roll' | 'notation';
export interface PassageNotationPreview { view:'notation'; xml:string }
export type PassagePreviewContent = ScorePassagePreview | PassageNotationPreview;

export interface ScorePassagePreview {
  notationAvailable?: true;
  durationBeats: number;
  parts: { id: string; name: string }[];
  events: {
    id: string; partId: string; voice: string; staff: number;
    kind: 'pitched' | 'unpitched' | 'rest';
    startTime: number; duration: number; pitch?: number; instrument?: string;
  }[];
}

/** Project fragment-owned notation onto the shared quarter-note timeline used for paste. */
export function scorePassagePreview(text: string): ScorePassagePreview {
  const fragment = parseScoreClipboard(text), { index, document } = clipboardSourceDocument(fragment);
  const lanes = new Map(fragment.lanes.map(lane => [lane.id, lane]));
  const declarations = new Map(childElements(child(document.documentElement!, 'part-list')!, 'score-part').map(part => {
    const midi = new Map(childElements(part, 'midi-instrument').map(item => [item.getAttribute('id'), item]));
    return [part.getAttribute('id'), new Map(childElements(part, 'score-instrument').map(item => {
      const id = item.getAttribute('id')!, name = childText(item, 'instrument-name')?.trim();
      let displayName = name;
      if (name && name.length > 4096) {
        const prefix = name.slice(0, 4095).replace(/[\uD800-\uDBFF]$/u, '');
        displayName = prefix + '…';
      }
      const mapping = midi.get(id);
      return [id, { name: displayName, key: mapping ? midiUnpitchedKey(childText(mapping, 'midi-unpitched')) : undefined }];
    }))];
  }));
  const spans = fragment.events.map(event => {
    const first = event.segments[0]!, last = event.segments.at(-1)!;
    return { event, first, start: rational(first.at), end: rational(last.at).add(last.duration) };
  });
  const start = spans.reduce((at, span) => span.start.compare(at) < 0 ? span.start : at, spans[0]!.start);
  const end = spans.reduce((at, span) => span.end.compare(at) > 0 ? span.end : at, spans[0]!.end);
  return {
    durationBeats: end.sub(start).valueOf(),
    parts: fragment.parts.map(({ id, name }) => ({ id, name })),
    events: spans.map(({ event, first, start: at, end }) => {
      const lane = lanes.get(first.lane)!, indexed = index.notes.get(first.id)!, note = indexed.view;
      const instruments = declarations.get(lane.part)!, refs = childElements(indexed.element, 'instrument');
      const instrumentId = refs.length === 1 ? refs[0]!.getAttribute('id') : !refs.length && instruments.size === 1 ? instruments.keys().next().value : undefined;
      const drum = event.kind === 'unpitched' && instrumentId ? instruments.get(instrumentId) : undefined;
      const pitch = note.pitch ? pitchToMidi(note.pitch, first.context.transpose) : drum?.key;
      return { id: event.id, partId: lane.part, voice: lane.voice, staff: lane.staff, kind: event.kind,
        startTime: at.sub(start).valueOf(), duration: end.sub(at).valueOf(),
        ...(pitch !== undefined ? { pitch } : {}), ...(drum?.name ? { instrument: drum.name } : {}) };
    }),
  };
}
