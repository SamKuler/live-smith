import { measureTimeline } from './measure-timeline.js';
import { resolveHarmonyWrite } from './harmony-symbol.js';
import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { contextAt, indexMusicXml } from './index.js';
import { croppedPitchContext, fragmentViewInterval, mapViewFifths, mapViewPitch, nativePitchView, contextViewInterval, viewInterval, type PitchViewInterval } from './layout-pitch-interval.js';
import type { PitchClass, HarmonyNumeral } from './annotation-types.js';
import { ScoreError, type ScoreEdit, type ScoreNoteInput, type ScorePitchView } from './types.js';

export function pitchPosition(index: ReturnType<typeof indexMusicXml>, p: { partId: string; measureIndex: number; offset: string; staff: number | null }, nextAtEnd = false) {
  const bars = index.measures.filter(bar => bar.partId === p.partId);
  const bar = bars[p.measureIndex] ?? (p.measureIndex === bars.length ? bars.at(-1) : undefined);
  if (!bar) throw new ScoreError('invalid-edit', 'Choose an existing score measure.');
  const offset = p.measureIndex === bars.length ? bar.span : new Fraction(p.offset);
  const next = nextAtEnd && offset.equals(bar.span) && bars[bar.measureIndex + 1];
  return contextAt(next || bar, next ? new Fraction(0) : offset, p.staff ?? 1);
}

export type RoutedPitchEdit = ScoreEdit & { sourcePitchOffset?: string };
/** Convert only absolute values entered on a visible score. Structural positions and identities stay native. */
export function nativePitchEdit(document: Document, routed: RoutedPitchEdit, target?: ScorePitchView, indexed?: ReturnType<typeof indexMusicXml>): ScoreEdit {
  const { sourcePitchOffset, ...visible } = routed;
  let edit: ScoreEdit = visible;
  if (edit.type === 'insert-annotation' && edit.annotation.kind === 'harmony') edit = { ...edit, annotation: resolveHarmonyWrite(edit.annotation) };
  if (edit.type === 'update-annotation' && edit.change.kind === 'harmony') edit = { ...edit, change: resolveHarmonyWrite(edit.change) };
  if (!target || nativePitchView(document.documentElement!) === target && !sourcePitchOffset) return edit;
  if (edit.type !== 'set-pitch' && edit.type !== 'insert-event' && edit.type !== 'add-chord-note' && edit.type !== 'set-key-signature' &&
    !(edit.type === 'insert-annotation' && ['grace', 'harmony'].includes(edit.annotation.kind)) &&
    !(edit.type === 'update-annotation' && ['grace', 'harmony'].includes(edit.change.kind))) return edit;
  const index = indexed ?? indexMusicXml(document), native = nativePitchView(document.documentElement!);
  function position(p: { partId: string; measureIndex: number; offset: string; staff: number | null }) {
    return contextViewInterval(pitchPosition(index, p), native, target!);
  }
  function note(id: string) {
    const source = index.notes.get(id), item = source?.view;
    if (!source || !item) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
    if (sourcePitchOffset) {
      const segment = croppedPitchContext(measureTimeline(index), source, new Fraction(sourcePitchOffset));
      if (segment) return fragmentViewInterval(segment, native, target!);
    }
    const bar = index.measures.find(bar => bar.partId === item.partId && bar.measureIndex === item.measureIndex)!;
    return viewInterval(bar, new Fraction(item.at).sub(bar.start), item.staff, native, target!);
  }
  function input(item: ScoreNoteInput, interval: () => PitchViewInterval): ScoreNoteInput {
    return item.kind === 'pitched' ? { ...item, pitch: mapViewPitch(item.pitch, interval(), true) } : item;
  }
  function pitchClass(p: PitchClass, value: PitchViewInterval): PitchClass {
    const pitch = mapViewPitch({ ...p, octave: 4 }, value, true); return { step: pitch.step, alter: pitch.alter ?? 0 };
  }
  function mapNumeral<T extends Partial<HarmonyNumeral>>(numeral: T, v: PitchViewInterval): T {
    if (!numeral.key) return numeral;
    const fifths = mapViewFifths(numeral.key.fifths, v, true);
    if (!Number.isInteger(v.chromatic) || !Number.isSafeInteger(fifths))
      throw new ScoreError('invalid-edit', 'This local key requires a whole-semitone transposition.');
    return { ...numeral, key: { ...numeral.key, fifths } };
  }
  switch (edit.type) {
    case 'set-pitch': return { ...edit, pitch: mapViewPitch(edit.pitch, note(edit.noteId), true) };
    case 'add-chord-note': return { ...edit, input: input(edit.input, () => note(edit.noteId)) };
    case 'insert-event': {
      if (edit.content.kind === 'rest') return edit;
      let value: PitchViewInterval | undefined;
      const interval = () => value ??= contextViewInterval(pitchPosition(index, edit.position, true), native, target);
      return { ...edit, content: { ...edit.content, notes: edit.content.notes.map(n => input(n, interval)) } };
    }
    case 'set-key-signature': {
      const context = pitchPosition(index, edit), current = contextViewInterval(context, native, target);
      let fifths = mapViewFifths(edit.fifths, current, true);
      const candidate = contextViewInterval(context, native, target, fifths);
      if (mapViewFifths(fifths, candidate) !== edit.fifths)
        fifths = mapViewFifths(edit.fifths, contextViewInterval(context, native, target, 0), true);
      if (!Number.isInteger(fifths) || mapViewFifths(fifths, contextViewInterval(context, native, target, fifths)) !== edit.fifths)
        throw new ScoreError('invalid-edit', 'This key requires a nontraditional signature in the original part.');
      const { declarationId, ...fields } = edit;
      const sourceKey = index.declarations.find(value => value.view.id === declarationId);
      // A source-wide signature can supply different displayed keys on separate staves.
      const scoped = edit.staff !== null && sourceKey?.view.staff === null;
      return { ...fields, ...(declarationId && !scoped ? { declarationId } : {}), fifths };
    }
    case 'insert-annotation': {
      const a = edit.annotation;
      if (a.kind === 'grace') return { ...edit, annotation: { ...a, pitch: mapViewPitch(a.pitch, note(a.noteId), true) } };
      if (a.kind === 'harmony') {
        const structure = resolveHarmonyWrite(a);
        if (structure.kindValue === 'none' && !structure.numeral) return { ...edit, annotation: structure };
        const v = position(a.position);
        const bass = structure.bass ? pitchClass(structure.bass, v) : null;
        return { ...edit, annotation: structure.numeral ? { ...structure, numeral: mapNumeral(structure.numeral, v), bass } : { ...structure, root: pitchClass(structure.root, v), bass } };
      }
      return edit;
    }
    case 'update-annotation': {
      const a = edit.change, existing = index.annotations.annotations.find(a => a.view.id === edit.annotationId)?.view;
      if (a.kind === 'grace' && a.pitch && existing?.kind === 'grace') return { ...edit, change: { ...a, pitch: mapViewPitch(a.pitch, note(a.noteId ?? existing.graceNoteId), true) } };
      if (a.kind === 'harmony' && existing?.kind === 'harmony') {
        const structure = resolveHarmonyWrite(a);
        if ((structure.kindValue ?? existing.chords[a.chordIndex]?.kind) === 'none' && existing.chords[a.chordIndex]?.numeral == null) return { ...edit, change: structure };
        const v = position(existing.position);
        return { ...edit, change: { ...structure, ...(structure.numeral ? { numeral: mapNumeral(structure.numeral, v) } : {}), ...(structure.root ? { root: pitchClass(structure.root, v) } : {}), ...(structure.bass ? { bass: pitchClass(structure.bass, v) } : {}) } };
      }
      return edit;
    }
    default: return edit;
  }
}

/** A single displayed key on a multi-instrument grand staff may require staff-specific source signatures. */
export function staffKeyEdits(document: Document, visible: Extract<ScoreEdit, { type: 'set-key-signature' }>, primary: typeof visible, target?: ScorePitchView) {
  if (visible.staff !== null || !target || nativePitchView(document.documentElement!) === target) return [];
  const index = indexMusicXml(document), { staffCount } = pitchPosition(index, visible);
  const edits: typeof visible[] = [];
  for (let staff = 2; staff <= staffCount; staff++) {
    const { declarationId: _id, ...entry } = visible;
    const local = nativePitchEdit(document, { ...entry, staff }, target, index) as typeof visible;
    if (local.fifths !== primary.fifths) edits.push(local);
  }
  return edits;
}
