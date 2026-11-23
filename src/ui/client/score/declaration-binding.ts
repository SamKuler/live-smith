import Fraction from 'fraction.js';
import type { ScoreDeclaration } from '../../../score/declaration-types.js';
import type { ScoreEngravingSource } from './binding.js';
import type { DrawnDeclaration } from './engraving-ownership.js';

export interface DeclarationGlyph { element: SVGElement; ids: string[] }
export interface DeclarationBindings { glyphs: DeclarationGlyph[]; unrendered: string[] }

/** Render columns map back to the canonical part clock, including carried system headers. */
export function bindScoreDeclarations(source: ScoreEngravingSource, drawn: readonly DrawnDeclaration[]): DeclarationBindings {
  const glyphs: DeclarationGlyph[] = [];
  function at(target: ScoreDeclaration): Fraction {
    const measure = source.timeline.measureMap.get(JSON.stringify([target.partId, target.measureIndex]))!;
    return source.timeline.start(measure).add(target.offset);
  }
  for (const glyph of drawn) {
    if (!(glyph.element instanceof SVGElement) || !glyph.element.querySelector('path,text,line')) continue;
    const interval = source.intervals[glyph.column]; if (!interval) continue;
    const time = glyph.offset === 'end' ? interval.end : interval.start.add(glyph.offset);
    const candidates = source.index.declarations.filter(value => value.kind === glyph.kind && value.partId === glyph.partId && (value.staff === null || value.staff === glyph.staff)
      && !(value.kind === 'clef' && value.additional) && (glyph.inherited ? at(value).compare(time) <= 0 : at(value).equals(time)));
    const latest = candidates.reduce<Fraction | undefined>((last, value) => !last || at(value).compare(last) > 0 ? at(value) : last, undefined);
    const exact = candidates.filter(value => latest?.equals(at(value)));
    // Authored order resolves a part-wide change followed by a staff-specific override at the same beat.
    const target = exact.at(-1);
    if (target && !target.generated) glyphs.push({ element: glyph.element, ids: [target.id] });
  }
  const rendered = new Set(glyphs.flatMap(glyph => glyph.ids));
  return { glyphs, unrendered: source.index.declarations.filter(value => !rendered.has(value.id)).map(value => value.id) };
}
