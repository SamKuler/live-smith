import Fraction from 'fraction.js';
import type { ScoreDeclaration } from '../../../score/declaration-types.js';
import { contextAt } from '../../../score/index.js';
import { measureKey } from '../../../score/measure-timeline.js';
import type { ScoreEngravingSource } from './binding.js';
import type { DrawnDeclaration } from './engraving-ownership.js';

export interface DeclarationGlyph { element: SVGElement; ids: string[]; staff?: number }
export interface DeclarationBindings { glyphs: DeclarationGlyph[]; unrendered: string[] }

/** Render columns map back to the canonical part clock, including carried system headers. */
export function bindScoreDeclarations(source: ScoreEngravingSource, drawn: readonly DrawnDeclaration[]): DeclarationBindings {
  const glyphs: DeclarationGlyph[] = [];
  const measure = (target: ScoreDeclaration) => source.timeline.measureMap.get(measureKey(target.partId, target.measureIndex))!;
  const at = (target: ScoreDeclaration) => source.timeline.start(measure(target)).add(target.offset);
  for (const glyph of drawn) {
    if (!(glyph.element instanceof SVGElement) || !glyph.element.querySelector('path,text,line')) continue;
    const interval = source.intervals[glyph.column]; if (!interval) continue;
    const time = glyph.offset === 'end' ? interval.end : interval.start.add(glyph.offset);
    // The index is in musical order, with authored order resolving same-beat overrides.
    const target = source.index.declarations.findLast(value => {
      if (value.kind !== glyph.kind || value.partId !== glyph.partId || value.staff !== null && value.staff !== glyph.staff) return false;
      if (value.kind === 'clef' && value.additional) return false;
      // Consecutive zero-time measures share a beat but retain separate printed columns.
      if (glyph.offset !== 'end' && source.measureColumns.get(measureKey(value.partId, value.measureIndex))!.left > glyph.column) return false;
      return glyph.inherited ? at(value).compare(time) <= 0 : at(value).equals(time);
    });
    if (!target || target.generated) continue;
    const sharedMeter = target.kind === 'time-signature' && target.staff === null && contextAt(measure(target), new Fraction(target.offset), glyph.staff).staffCount > 1;
    glyphs.push({ element: glyph.element, ids: [target.id], ...(sharedMeter ? { staff: glyph.staff } : {}) });
  }
  const rendered = new Set(glyphs.flatMap(glyph => glyph.ids));
  return { glyphs, unrendered: source.index.declarations.filter(value => !rendered.has(value.id)).map(value => value.id) };
}
