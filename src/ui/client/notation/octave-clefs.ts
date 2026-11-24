import type { ClefInstruction, OpenSheetMusicDisplay, VexFlowMeasure, VexFlowStaffEntry } from 'opensheetmusicdisplay';

type Library = typeof import('opensheetmusicdisplay');
type Stave = ReturnType<VexFlowMeasure['getVFStave']>;
type Context = ReturnType<Stave['getContext']>;
interface Glyph {
  point: number;
  bbox: { getX(): number; getY(): number; getW(): number; getH(): number };
  stave: Stave;
  y_shift: number;
  getContext(): Context;
  render(context: Context, x: number, y: number): void;
  renderToStave(x: number): void;
}

function attachNumber(owner: { glyph: Glyph }, shift: number) {
  const glyph = owner.glyph, Glyph = glyph.constructor as new(code: string, point: number) => Glyph;
  const digits = Array.from(String(7 * Math.abs(shift) + 1), n => new Glyph('v' + n, glyph.point / 2));
  const width = digits.reduce((sum, digit) => sum + digit.bbox.getW(), 0);
  const top = Math.min(...digits.map(d => d.bbox.getY()));
  const bottom = Math.max(...digits.map(d => d.bbox.getY() + d.bbox.getH()));
  const draw = glyph.renderToStave;
  glyph.renderToStave = function(x) {
    draw.call(this, x);
    const box = this.bbox, gap = this.point / 20;
    const clefTop = this.stave.getYForGlyphs() + this.y_shift + box.getY();
    const baseline = shift > 0 ? clefTop - gap - bottom : clefTop + box.getH() + gap - top;
    let left = x + box.getX() + (box.getW() - width) / 2;
    for (const digit of digits) {
      digit.render(this.getContext(), left - digit.bbox.getX(), baseline);
      left += digit.bbox.getW();
    }
  };
}

/** OSMD 2.3 has native octave attachments for treble ±8 and bass −8. Other
 * octave clefs use the same music-font digits, placed from the clef's ink bounds. */
export function octaveClefEngraver(library: Library): typeof OpenSheetMusicDisplay {
  function visualClef(clef: ClefInstruction) {
    const shift = clef.OctaveOffset;
    if (!shift || clef.ClefType === library.ClefEnum.TAB) return clef;
    const { type } = library.VexFlowConverter.Clef(clef);
    if (Math.abs(shift) === 1 && (type === 'treble' || type === 'bass' && shift < 0)) return clef;
    return new library.ClefInstruction(clef.ClefType, 0, clef.Line);
  }

  // OSMD owns these three clef factories. Scope the hooks to its synchronous
  // layout calls so concurrent loads and other renderer instances stay independent.
  function layout(run: () => void) {
    const measure = library.VexFlowMeasure.prototype, factory = library.VexFlowGraphicalSymbolFactory.prototype;
    const begin = measure.addClefAtBegin, end = measure.addClefAtEnd, inline = factory.createInStaffClef;
    measure.addClefAtBegin = function(clef) {
      const visual = visualClef(clef);
      begin.call(this, visual);
      if (visual !== clef && this.rules.RenderClefsAtBeginningOfStaffline) {
        this.octaveOffset = clef.OctaveOffset;
        const modifier = this.getVFStave().getModifiers(library.StavePositionEnum.BEGIN, 'clefs').at(-1)!;
        attachNumber(modifier as unknown as { glyph: Glyph }, clef.OctaveOffset);
      }
    };
    measure.addClefAtEnd = function(clef, visible = true) {
      const visual = visualClef(clef);
      end.call(this, visual, visible);
      if (visual !== clef && visible && !this.isTabMeasure) {
        const modifier = this.getVFStave().getModifiers(library.StavePositionEnum.END, 'clefs')[0]!;
        attachNumber(modifier as unknown as { glyph: Glyph }, clef.OctaveOffset);
      }
    };
    factory.createInStaffClef = function(entry, clef) {
      const visual = visualClef(clef);
      inline.call(this, entry, visual);
      if (visual !== clef) attachNumber((entry as VexFlowStaffEntry).vfClefBefore as unknown as { glyph: Glyph }, clef.OctaveOffset);
    };
    try { run(); }
    finally {
      measure.addClefAtBegin = begin;
      measure.addClefAtEnd = end;
      factory.createInStaffClef = inline;
    }
  }

  return class extends library.OpenSheetMusicDisplay {
    override updateGraphic() { layout(() => super.updateGraphic()); }
    override render() { layout(() => super.render()); }
  };
}
