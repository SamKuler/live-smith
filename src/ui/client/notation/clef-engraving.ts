import Fraction from 'fraction.js';
import type { ClefInstruction, KeyInstruction, MusicSheet, OpenSheetMusicDisplay, SourceStaffEntry, VexFlowMeasure, VexFlowStaffEntry } from 'opensheetmusicdisplay';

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

interface ClefGlyph {
  glyph: Glyph;
  clef: { line: number };
  setType(type: string, size: string): void;
}

interface KeySignature {
  accList: { type: string; line: number }[];
  formatted: boolean;
  convertAccLines(clef: string, type: string, accidentals: KeySignature['accList']): void;
}

// VexFlow indexes its traditional clef-specific patterns from the first
// accidental. A partial cancellation contains only the suffix of the old key.
function keepCancelledDegrees(key: KeySignature) {
  if (!Object.hasOwn(key, 'convertAccLines')) {
    const convert = key.convertAccLines;
    key.convertAccLines = function(clef, type, accidentals) {
      if (accidentals[0]?.type === 'n' && this.accList.at(-1)?.type === type) {
        const retained = this.accList.length - accidentals.length;
        const prefix = Array.from({ length: retained }, () => ({ type, line: 0 }));
        convert.call(this, clef, type, [...prefix, ...accidentals]);
      } else convert.call(this, clef, type, accidentals);
    };
  }
  key.formatted = false;
}

function partialCancellation(current: KeyInstruction, previous: KeyInstruction | undefined) {
  return previous && current.Key * previous.Key > 0 && Math.abs(current.Key) < Math.abs(previous.Key);
}

/** OSMD retains clef context but omits its MusicXML print-object flag while reading. */
export function applyClefVisibility(library: Library, sheet: MusicSheet, visibility: ReadonlyMap<string, boolean>): void {
  const beats = (value: import('opensheetmusicdisplay').Fraction) => new Fraction(value.GetExpandedNumerator(), value.Denominator).mul(4).toFraction();
  for (const [column, measure] of sheet.SourceMeasures.entries()) {
    const apply = (entries: readonly SourceStaffEntry[], offset: string, end = false) => {
      for (const [staffIndex, staff] of sheet.Staves.entries()) {
        const entry = entries[staffIndex]; if (!entry) continue;
        const key = (at: number, beat: string) => JSON.stringify([staff.ParentInstrument.IdString, staff.Id, at, beat]);
        // OSMD can carry a following measure's initial clef into this end slot.
        const visible = (end ? visibility.get(key(column + 1, '0')) : undefined) ?? visibility.get(key(column, offset));
        if (visible !== undefined) for (const instruction of entry.Instructions)
          if (instruction instanceof library.ClefInstruction) instruction.PrintObject = visible;
      }
    };
    apply(measure.FirstInstructionsStaffEntries, '0');
    for (const container of measure.VerticalSourceStaffEntryContainers) apply(container.StaffEntries, beats(container.Timestamp));
    apply(measure.LastInstructionsStaffEntries, beats(measure.Duration), true);
  }
}

export function clefEngraver(library: Library, endClefVisibility?: WeakMap<object, boolean>): typeof OpenSheetMusicDisplay {
  const { G, F, C, TAB } = library.ClefEnum;
  const cClefs = ['soprano', 'mezzo-soprano', 'alto', 'tenor', 'baritone-c'] as const;
  const neutral = new library.ClefInstruction();
  const unannotated = library.VexFlowConverter.Clef(neutral).annotation;

  // G4 is two lines above middle C, F3 two below. Equivalent C clefs
  // supply VexFlow's note, ledger and key-signature geometry at these lines.
  function equivalent(clef: ClefInstruction) {
    const line = clef.Line;
    if (clef.ClefType === G && line >= 3 && line <= 5) return { type: cClefs[line - 3]!, glyph: 'treble' };
    if (clef.ClefType === F && line >= 1 && line <= 2) return { type: cClefs[line + 1]!, glyph: 'bass' };
    if (clef.ClefType === C && line === 5) return { type: cClefs[4], glyph: cClefs[4] };
  }

  function needsNumber(clef: ClefInstruction) {
    const shift = clef.OctaveOffset;
    if (!shift || clef.ClefType === TAB) return false;
    return !(Math.abs(shift) === 1 && clef.ClefType === G && clef.Line === 2 ||
      shift === -1 && clef.ClefType === F && clef.Line === 4);
  }

  function placeGlyph(owner: ClefGlyph, clef: ClefInstruction, size: 'default' | 'small') {
    const mapped = equivalent(clef);
    if (mapped && mapped.glyph !== mapped.type) {
      owner.setType(mapped.glyph, size);
      owner.clef.line = 5 - clef.Line;
    }
    if (needsNumber(clef)) attachNumber(owner, clef.OctaveOffset);
  }

  // Each renderer owns its output objects. Only the synchronous OSMD layout
  // runs with these factories installed, including the first layout during load.
  function layout(run: () => void) {
    const converter = library.VexFlowConverter, measure = library.VexFlowMeasure.prototype;
    const factory = library.VexFlowGraphicalSymbolFactory.prototype;
    const convert = converter.Clef, makeNote = converter.StaveNote, begin = measure.addClefAtBegin, end = measure.addClefAtEnd, inline = factory.createInStaffClef;
    const keyAtBegin = measure.addKeyAtBegin, keyInside = factory.createInStaffKey;
    converter.Clef = function(clef, size) {
      const mapped = equivalent(clef);
      if (mapped) return { ...convert(neutral, size), type: mapped.type };
      const result = convert(clef, size);
      if (needsNumber(clef)) result.annotation = unannotated;
      return result;
    };
    converter.StaveNote = function(entry) {
      const note = makeNote(entry);
      // Centered measure rests can cover an inline clef. Let the formatter use
      // their onset, as it already does for measure rests beside inline keys.
      if (note.isCenterAligned() && entry.parentStaffEntry.parentMeasure.staffEntries.some(staffEntry =>
        staffEntry.relInMeasureTimestamp.RealValue > 0 && staffEntry.sourceStaffEntry?.Instructions.some(value => value instanceof library.ClefInstruction && value.PrintObject))) {
        note.setCenterAlignment(false); note.setXShift(0);
      }
      return note;
    };
    measure.addClefAtBegin = function(clef) {
      if (!clef.PrintObject) { this.octaveOffset = clef.OctaveOffset; return; }
      begin.call(this, clef);
      if (this.rules.RenderClefsAtBeginningOfStaffline) {
        const modifier = this.getVFStave().getModifiers(library.StavePositionEnum.BEGIN, 'clefs').at(-1)!;
        placeGlyph(modifier as unknown as ClefGlyph, clef, 'default');
      }
    };
    measure.addClefAtEnd = function(clef, visible = true) {
      if (!clef.PrintObject) return;
      const previous = this.getVFStave().getModifiers(library.StavePositionEnum.END, 'clefs')[0];
      end.call(this, clef, visible);
      if (!this.isTabMeasure) {
        const modifier = this.getVFStave().getModifiers(library.StavePositionEnum.END, 'clefs')[0]!;
        // An invisible alignment request leaves an existing end clef unchanged.
        if (visible || !previous) endClefVisibility?.set(modifier, visible);
        if (visible) placeGlyph(modifier as unknown as ClefGlyph, clef, 'small');
      }
    };
    factory.createInStaffClef = function(entry, clef) {
      if (!clef.PrintObject) return;
      inline.call(this, entry, clef);
      placeGlyph((entry as VexFlowStaffEntry).vfClefBefore as unknown as ClefGlyph, clef, 'small');
    };
    measure.addKeyAtBegin = function(current, previous, clef) {
      keyAtBegin.call(this, current, previous, clef);
      if (partialCancellation(current, previous)) {
        const key = this.getVFStave().getModifiers(library.StavePositionEnum.BEGIN, 'keysignatures')[0];
        if (key) {
          keepCancelledDegrees(key as unknown as KeySignature);
          this['updateInstructionWidth']();
        }
      }
    };
    factory.createInStaffKey = function(entry, current, previous, clef) {
      keyInside.call(this, entry, current, previous, clef);
      const key = (entry as VexFlowStaffEntry).vfKeys?.at(-1);
      if (key && partialCancellation(current, previous)) keepCancelledDegrees((key as unknown as { keySignature: KeySignature }).keySignature);
    };
    try { run(); }
    finally {
      converter.Clef = convert;
      converter.StaveNote = makeNote;
      measure.addClefAtBegin = begin;
      measure.addClefAtEnd = end;
      factory.createInStaffClef = inline;
      measure.addKeyAtBegin = keyAtBegin;
      factory.createInStaffKey = keyInside;
    }
  }

  return class extends library.OpenSheetMusicDisplay {
    override updateGraphic() { layout(() => super.updateGraphic()); }
    override render() { layout(() => super.render()); }
  };
}
