import { compatibleInstrumentIds } from './instrument-choices.js';
import { instrumentPartAt } from './percussion-position.js';
import { randomUUID } from 'node:crypto';
import type { Document } from '@xmldom/xmldom';
import { hasUnsupportedNotePlay } from './note-playback.js';
import Fraction from 'fraction.js';
import { applyAnnotationEdit } from './annotations.js';
import { checkCueChange, setCue } from './cue-edit.js';
import type { ScoreClipboardFragment } from './clipboard-fragment.js';
import type { clipboardSourceDocument } from './clipboard-source.js';
import { transformTargetTime } from './event-transform-plan.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { materializeBarRest } from './layout-rests.js';
import { measureTimeline } from './measure-timeline.js';
import type { RhythmEffect } from './rhythm-edit.js';
import { memberTuplets } from './rhythm-tuplets.js';
import { ScoreError, type ScorePasteTarget } from './types.js';
import { child, childElements, childText } from './xml.js';

export interface ScorePasteCue { label?: string; instrumentId?: string }
const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };

export function parsePasteCue(value: unknown): ScorePasteCue | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.entries(value).some(([key, text]) => !['label', 'instrumentId'].includes(key) || typeof text !== 'string' || !text.trim() || text.length > 4096))
    return fail('Choose a valid cue label and destination instrument.');
  return value as ScorePasteCue;
}

/** Plan against native bars before rhythm editing can fill the lane or resegment ties. */
export function prepareCuePaste(document: Document, fragment: ScoreClipboardFragment, source: ReturnType<typeof clipboardSourceDocument>,
  target: ScorePasteTarget, cue: ScorePasteCue, remapped: boolean, index = indexMusicXml(document)) {
  parsePasteCue(cue);
  if (target.insertion || remapped) return fail('Paste as cue uses an independent voice at the selected position.');
  const lane = fragment.lanes[0]!;
  if (fragment.lanes.length !== 1 || !fragment.events.some(event => event.kind === 'pitched') || fragment.events.some(event => event.kind === 'unpitched'))
    return fail('Choose pitched notes from one source staff and voice for the cue.');
  const partName = fragment.parts.find(part => part.id === lane.part)!.name;
  const label = cue.label?.trim() ?? partName.trim();
  const clock = measureTimeline(index);
  if (typeof target.voice !== 'string' || !target.voice.trim() || !Number.isSafeInteger(target.staff) || target.staff < 1)
    return fail('Choose a valid clipboard destination.');
  const anchor = transformTargetTime(index, target);
  const intervals = fragment.events.flatMap(event => event.segments.map(segment => {
    const start = anchor.add(segment.at);
    return { start, end: start.add(segment.duration) };
  }));
  const start = intervals.reduce((a, b) => a.compare(b.start) < 0 ? a : b.start, intervals[0]!.start);
  const end = intervals.reduce((a, b) => a.compare(b.end) > 0 ? a : b.end, intervals[0]!.end);
  const bars = index.measures.filter(bar => bar.partId === target.partId && clock.start(bar).compare(end) < 0 && clock.start(bar).add(bar.span).compare(start) > 0);
  let covered = start;
  const occupied = new Set([target.voice]), emptyStaff: IndexedScoreMeasure[] = [];
  for (const bar of bars) {
    if (clock.start(bar).compare(covered) > 0) break;
    covered = clock.start(bar).add(bar.span);
    const writtenOffsets = bar.contexts.filter(context => context.at.compare(bar.span) < 0).map(context => context.at.toFraction());
    for (const at of new Set(writtenOffsets)) {
      const setup = contextAt(bar, new Fraction(at), target.staff);
      if (target.staff > setup.staffCount || setup.alternate || setup.clef === 'TAB' || setup.partTranspose?.clef && childText(setup.partTranspose.clef,'sign') === 'TAB')
        return fail('Choose a native pitched destination staff for the cue.');
    }
    let hasNotes = false;
    for (const entry of childElements(bar.element)) {
      if (Number(childText(entry, 'staff') ?? 1) !== target.staff) continue;
      if (entry.localName === 'note') { hasNotes = true; occupied.add(childText(entry, 'voice') ?? '1'); }
      if (entry.localName === 'direction' || entry.localName === 'forward') {
        const voice = childText(entry, 'voice'); if (voice) occupied.add(voice);
      }
    }
    if (!hasNotes) emptyStaff.push(bar);
  }
  if (!bars.length || covered.compare(end) < 0 || clock.start(bars[0]!).compare(start) > 0) return fail('Place the complete cue inside existing destination measures.');
  let number = 1;
  while (occupied.has(String(number))) number++;
  const voice = String(number);
  const declaration = childElements(child(document.documentElement!, 'part-list')!, 'score-part').find(part => part.getAttribute('id') === target.partId)!;
  const declared = childElements(declaration, 'score-instrument').map(value => value.getAttribute('id')!);
  const first = bars[0]!;
  const part = instrumentPartAt(index, {partId:target.partId, measureIndex:first.measureIndex, offset:start.sub(clock.start(first)).toFraction()});
  const instruments = compatibleInstrumentIds(part, declared, ['pitched']);
  if (declared.length && !instruments.length) return fail('Choose a native pitched destination staff for the cue.');
  if (cue.instrumentId && !instruments.includes(cue.instrumentId)) return fail('Choose an instrument declared by the destination part.');
  const instrumentId = cue.instrumentId ?? (instruments.length === 1 ? instruments[0] : undefined);
  const tupletFor = memberTuplets([...source.index.notes.values()], source.tuplets, 'outer');
  for (const event of fragment.events) {
    const peers = event.segments.map(segment => source.index.notes.get(segment.id)!);
    checkCueChange(peers, true);
    for (const note of peers) {
      if (tupletFor(note)?.complete === false) return fail('Select the complete tuplet to paste it as a cue.');
      const { element } = note;
      const refs = childElements(element, 'instrument');
      if (refs.length > 1 || hasUnsupportedNotePlay(element) || child(element, 'listen'))
        return fail('Choose cue notes with a single instrument and no independent play or listen instructions.');
      if (!instruments.length) for (const ref of refs) element.removeChild(ref);
    }
  }
  const mapping = { lane: lane.id, to: { partId: target.partId, voice, staff: target.staff, ...(instrumentId ? { instrumentId } : {}) } };
  return { mapping, lane, label, partName, bars, emptyStaff, index, instruments, instrumentRequired: instruments.length > 1 && !instrumentId };
}

export function writeCuePrincipalRests(plan: ReturnType<typeof prepareCuePaste>, target: ScorePasteTarget) {
  for (const bar of plan.emptyStaff) materializeBarRest(plan.index, bar, { id: 'ls-note-' + randomUUID(), voice: target.voice, staff: target.staff });
}

export function markPastedCue(document: Document, index: ReturnType<typeof indexMusicXml>, effect: RhythmEffect, plan: ReturnType<typeof prepareCuePaste>) {
  const starts = effect.sustains.filter(sustain => sustain.source.kind === 'paste').map(sustain => {
    const peers = sustain.segmentIds.map(id => index.notes.get(id)!);
    setCue(peers, true);
    return peers[0]!.view;
  });
  const measures = new Set(plan.bars.map(bar => bar.measureIndex));
  const { partId, voice, staff } = plan.mapping.to;
  for (const note of index.notes.values()) {
    if (note.view.partId !== partId || note.view.staff !== staff || note.view.voice !== voice || !measures.has(note.view.measureIndex)) continue;
    if (note.view.kind === 'rest') setCue([note], true);
    child(note.element, 'type')?.removeAttribute('size');
  }
  const first = starts.reduce((a, b) => new Fraction(a.at).compare(b.at) <= 0 ? a : b);
  const bar = plan.index.measures.find(bar => bar.partId === partId && bar.measureIndex === first.measureIndex)!;
  applyAnnotationEdit(document, { type: 'insert-annotation', annotation: { kind: 'words', text: plan.label, placement: 'above',
    position: { partId, staff, voice, measureIndex: first.measureIndex, offset: new Fraction(first.at).sub(bar.start).toFraction() } } });
}
