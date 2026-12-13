import type { RhythmInstruction } from 'opensheetmusicdisplay';
import type { Flow } from 'vexflow';

type Library = typeof import('opensheetmusicdisplay');
type MeterModifier = Flow.TimeSignature & { setWidth(width: number): void };

/** OSMD aligns all time modifiers on a stave to one x coordinate. Keep the
 * fractions in a single modifier so the formatter reserves their full width. */
function compose(modifier: MeterModifier, fractions: readonly string[], gap: number) {
  const separator = Object.create(modifier) as {
    topLine: number;
    bottomLine: number;
    makeTimeSignatureGlyph(top: string[], bottom: string[]): Flow.Glyph;
  };
  // Center VexFlow's additive plus between the numerator and denominator.
  separator.topLine = (separator.topLine + separator.bottomLine) / 2;
  const plus = separator.makeTimeSignatureGlyph(['+'], []);
  const glyphs = fractions.flatMap((spec, index) => {
    const fraction = modifier.parseTimeSpec(spec).glyph;
    return index ? [plus, fraction] : [fraction];
  });
  modifier.setWidth(glyphs.reduce((width, glyph) => width + glyph.getMetrics().width, gap * (glyphs.length - 1)));
  const group = modifier.getTimeSig().glyph as Flow.Glyph & { stave: Flow.Stave };
  group.renderToStave = function(x) {
    for (const glyph of glyphs) {
      glyph.setStave(this.stave).setContext(this.getContext()).renderToStave(x);
      x += glyph.getMetrics().width + gap;
    }
  };
}

/** The system builder reuses the rhythm instruction for courtesy signatures. */
export function installMixedMeters(library: Library, meters: ReadonlyMap<RhythmInstruction, readonly string[]>) {
  const converter = library.VexFlowConverter, convert = converter.TimeSignature;
  converter.TimeSignature = function(rhythm) {
    const modifier = convert(rhythm), fractions = meters.get(rhythm);
    if (fractions) compose(modifier as MeterModifier, fractions, library.unitInPixels / 4);
    return modifier;
  };
  return () => { converter.TimeSignature = convert; };
}
