import { applyStaffBarlineEnds, installStaffBarlines, withStaffAccidentals } from './staff-barline-engraving.js';
import { engraveStaffSizes, prepareStaffSizes, installStaffSpacing, scaleStaffLayer, staffFrame } from './staff-engraving.js';
import { applyWrittenBeamLevels, beamMarkAddress, installSharedBeams, prepareSharedBeams, type WrittenBeamStems } from './beam-engraving.js';
import { applyClefVisibility, clefEngraver } from '../notation/clef-engraving.js';
import { installHarmonySymbols, installSymbolSpacing, installHarmonyDividers, minimumSymbolWidth, withHarmonyLabels } from './harmony-engraving.js';
import { placePointLabels, type DrawnTempo } from './point-engraving.js';
import { identifyEngravedWords, type EngravedWordOwners } from './word-engraving.js';
import { installFiguredBass } from './figured-bass-engraving.js';
import { installLyricExtends } from './lyric-engraving.js';
import { placeRehearsals } from './rehearsal-engraving.js';
import { installMixedMeters } from './mixed-meter-engraving.js';
import Fraction from 'fraction.js';
import type { InstantaneousTempoExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/InstantaneousTempoExpression.js';
import type { MultiExpression } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Expressions/MultiExpression.js';
import type { VexFlowPedal } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/Graphical/VexFlow/VexFlowPedal.js';
import type { GraphicalMusicSheet, Tuplet, VexFlowVoiceEntry, GraphicalLabel, GraphicalVoiceEntry, MusicSystem, SourceMeasure, OpenSheetMusicDisplay, StaffLine, VexFlowGraphicalNote, VexFlowMeasure } from 'opensheetmusicdisplay';
import type { TremoloBetweenNotes } from 'opensheetmusicdisplay/build/dist/src/MusicalScore/VoiceData/Note.js';
import type { NoteSpanKind } from '../../../score/symbol-types.js';
import { sectionEndOffset, writtenCueClass, type ScoreEngravingSource } from './binding.js';

type VexNote = VexFlowGraphicalNote['vfnote'][0];
interface Drawable {
  draw(): unknown;
  getAttribute(name: string): string;
  getContext(): { openGroup(name: string, id?: string): Node | undefined; closeGroup(): void };
}
interface Modifier extends Drawable {
  getNote(): VexNote;
  getIndex(): number;
  getCategory(): string;
  type?: string;
  delayed?: boolean;
}
interface RenderedTuplet extends Drawable { getNotes(): VexNote[] }

type TupletSlots = (RenderedTuplet | undefined)[];
type TupletSegment = { measure: VexFlowMeasure; entries: VexFlowVoiceEntry[]; slots: TupletSlots; index: number };
function drawnTuplets(measure: VexFlowMeasure): Record<string, TupletSlots> { return measure['vftuplets']; }

/** OSMD retains the source tuplet across columns but builds separate drawings,
 * leaving an empty slot when a column contains a single member. Use its native
 * builder for the whole span on each line, without applying the time ratio again. */
function installColumnTuplets(sheet: GraphicalMusicSheet, scales: ReadonlyMap<string, number>) {
  const calculator = sheet.GetCalculator, calculate = calculator['calculateTupletNumbers'];
  const restore: (() => void)[] = [];
  function reset() {
    for (const undo of restore) undo();
    restore.length = 0;
  }
  calculator['calculateTupletNumbers'] = function() {
    reset();
    calculate.call(this);
    const groups = new Map<Tuplet, TupletSegment[]>();
    for (const system of this['musicSystems']) for (const line of system.StaffLines) {
      for (const measure of line.Measures as VexFlowMeasure[]) for (const [voice, tuplets] of Object.entries(measure['tuplets'])) {
        const slots = drawnTuplets(measure)[voice]!;
        for (const [index, [source, entries]] of tuplets.entries()) {
          const members = groups.get(source) ?? [];
          members.push({ measure, entries, slots, index });
          groups.set(source, members);
        }
      }
    }
    for (const [source, segments] of groups) {
      if (segments.every(segment => segment.measure.parentSourceMeasure === segments[0]!.measure.parentSourceMeasure)) continue;
      const lines = new Map<StaffLine, TupletSegment[]>();
      for (const segment of segments) {
        const line = segment.measure.ParentStaffLine, local = lines.get(line) ?? [];
        local.push(segment); lines.set(line, local);
      }
      for (const local of lines.values()) join(source, local, segments);
    }
  };
  return () => { reset(); calculator['calculateTupletNumbers'] = calculate; };

  function join(source: Tuplet, segments: TupletSegment[], all: TupletSegment[]) {
    const owner = segments.at(-1)!;
    if (segments.length === 1 && owner.slots[owner.index]) return;
    // OSMD skips isolated stems. Build from the real group to retain its
    // ratio and bracket options, then limit the drawing to this line.
    const isolated = segments.length === 1;
    const entries = (isolated ? all : segments).flatMap(segment => segment.entries);
    const drawing = Object.create(owner.measure) as VexFlowMeasure;
    drawing['tuplets'] = { 0: [[source, entries]] };
    const methods = entries.map(entry => entry.vfStaveNote.setTuplet);
    for (const entry of entries) entry.vfStaveNote.setTuplet = function() { return this; };
    try { drawing.finalizeTuplets(); }
    finally { entries.forEach((entry, i) => { entry.vfStaveNote.setTuplet = methods[i]!; }); }
    const glyph = drawnTuplets(drawing)[0]![0]!;
    if (isolated) glyph.getNotes().splice(0, entries.length, owner.entries[0]!.vfStaveNote);
    if (scales.size) {
      const draw = glyph.draw;
      glyph.draw = function() {
        const frame = staffFrame(owner.measure, scales);
        if (frame.scale === 1) return draw.call(this);
        const context = this.getContext(), layer = context.openGroup('shared-tuplet');
        try { return draw.call(this); }
        finally {
          context.closeGroup();
          if (layer instanceof Element) scaleStaffLayer(layer, { scale: 1 / frame.scale, origin: frame.origin });
        }
      };
    }
    for (const segment of segments) {
      const { slots, index } = segment, previous = slots[index];
      slots[index] = segment === owner ? glyph : undefined;
      restore.push(() => { slots[index] = previous; });
      if (!previous) for (const entry of segment.entries) {
        const note = entry.vfStaveNote as unknown as { tupletStack: RenderedTuplet[] };
        note.tupletStack.push(glyph);
        restore.push(() => { note.tupletStack.pop(); });
      }
    }
  }
}

interface Tie extends Drawable { first_note?: VexNote; last_note?: VexNote; first_indices: number[]; last_indices: number[]; text?: string }
export interface EngravingGlyph {
  element: Element;
  heads: { note: VexNote; index: number }[];
  kind: 'modifier' | 'tie' | 'tuplet';
  category?: string;
  modifier?: Pick<Modifier, 'type' | 'delayed'>;
  noteSpan?: NoteSpanKind;
}

export type DrawnExpression = { element: Element } & ({ ids: readonly string[] } | { tremolo: TremoloBetweenNotes });
export interface DrawnDeclaration {
  element: Element;
  kind: 'clef' | 'key-signature' | 'time-signature';
  partId: string;
  staff: number;
  column: number;
  offset: string | 'end';
  inherited: boolean;
}
interface StaveModifier { getCategory(): string; draw(stave: ReturnType<VexFlowMeasure['getVFStave']>, ...args: unknown[]): unknown }

/** Keep VexFlow's full tie curve, leaving a quarter-space clearance around a meter it crosses. */
function clearMeterTies(measure: VexFlowMeasure, scales: ReadonlyMap<string, number>, unit: number) {
  const group = measure.getSVGGElement();
  const meter = group?.querySelector<SVGGraphicsElement>('.vf-timesignature')?.getBBox?.();
  if (!meter) return;
  const gap = unit / 4, halfWidth = meter.width * staffFrame(measure, scales).scale / 2 + gap;
  const center = meter.x + meter.width / 2, left = center - halfWidth, right = center + halfWidth;
  const top = meter.y - gap, bottom = meter.y + meter.height + gap;
  const ties = [...group.querySelectorAll<SVGGElement>('.vf-stavetie')].filter(tie => {
    const box = tie.getBBox();
    return box.x < left && box.x + box.width > right && box.y < bottom && box.y + box.height > top;
  });
  if (!ties.length) return;
  const clip = document.createElementNS('http://www.w3.org/2000/svg', 'clipPath');
  const path = document.createElementNS(clip.namespaceURI, 'path'), box = group.getBBox();
  clip.id = 'score-meter-' + window.crypto.randomUUID();
  path.setAttribute('clip-rule', 'evenodd');
  path.setAttribute('d', `M${box.x} ${box.y}h${box.width}v${box.height}h${-box.width}Z M${left} ${top}H${right}V${bottom}H${left}Z`);
  clip.append(path); group.ownerSVGElement!.append(clip);
  for (const tie of ties) tie.setAttribute('clip-path', `url(#${clip.id})`);
}

/** VexFlow combines notes, modifiers and label padding at each shared tick.
 * Its metrics exclude the elastic padding included in TickContext.getWidth(). */
export function minimumInkWidth(measures: VexFlowMeasure[], unit: number) {
  const ticks = new Set<ReturnType<VexNote['getTickContext']>>();
  for (const measure of measures) {
    if (!measure?.isVisible()) continue;
    for (const voice of Object.values(measure.vfVoices)) {
      for (const note of voice.getTickables() as VexNote[]) ticks.add(note.getTickContext());
    }
  }
  let width = 0;
  for (const tick of ticks) width += tick.getMetrics().width;
  return width / unit;
}

/** Apply the shared width after OSMD has measured the column. An elongation
 * beyond the initial rhythm already represents a minimum for text clearance. */
function applyMeasureWidths(engine: OpenSheetMusicDisplay, source: ScoreEngravingSource, unit: number, restore: (() => void)[]) {
  const rules = engine.EngravingRules, width = rules.MultipleRestMeasureDefaultWidth;
  const calculator = engine.GraphicSheet.GetCalculator, measureWidth = calculator.calculateMeasureWidthFromStaffEntries;
  const originals = new Map<SourceMeasure, number>();
  calculator.calculateMeasureWidthFromStaffEntries = function(measures, initial) {
    const measured = measureWidth.call(this, measures, initial);
    if (!measured) return measured; // OSMD skips columns without visible staves.
    const measure = measures[0]!.parentSourceMeasure;
    const factor = source.widthFactors.get(measure.measureListIndex);
    if (factor === undefined) return measured;
    const original = originals.get(measure) ?? measure.WidthFactor;
    originals.set(measure, original);
    const minimum = factor < 1 && measured === initial ? Math.min(1, minimumInkWidth(measures as VexFlowMeasure[], unit) / measured) : 1;
    measure.WidthFactor = original * Math.max(factor, minimum);
    return measured;
  };
  restore.unshift(() => {
    calculator.calculateMeasureWidthFromStaffEntries = measureWidth;
    for (const [measure, original] of originals) measure.WidthFactor = original;
  });
  // The system builder substitutes a fixed width for each folded rest.
  // Its widest explicit member governs that width until the group expands.
  for (const { start, end } of source.restRanges) {
    const bar = engine.GraphicSheet.MeasureList[start]![0]!;
    if (!bar.isMultiRestMeasure()) continue;
    let largest = 0;
    for (let i = start; i <= end; i++) largest = Math.max(largest, source.widthFactors.get(i) ?? 0);
    const reset = bar.resetLayout;
    bar.resetLayout = function() {
      rules.MultipleRestMeasureDefaultWidth = width * (largest || 1);
      reset.call(this);
    };
    restore.push(() => { bar.resetLayout = reset; rules.MultipleRestMeasureDefaultWidth = width; });
  }
}

/** Capture ownership while VexFlow draws: its modifier containers and tie IDs are shared by chord heads. */
export function selectionEngraver(library: typeof import('opensheetmusicdisplay'), {
  glyphs = [], expressions = [], declarations = [], getSource, captureGlyphs = true,
}: {
  glyphs?: EngravingGlyph[]; expressions?: DrawnExpression[]; declarations?: DrawnDeclaration[];
  getSource?: () => ScoreEngravingSource | undefined; captureGlyphs?: boolean;
}): typeof OpenSheetMusicDisplay {
  const tabTieKinds = new Map<string, NoteSpanKind>([
    [library.TieTypes.SIMPLE, 'tie'], [library.TieTypes.HAMMERON, 'hammer-on'],
    [library.TieTypes.PULLOFF, 'pull-off'], [library.TieTypes.SLIDE, 'slide'],
  ]);
  const endClefVisibility = new WeakMap<object, boolean>();
  return class extends clefEngraver(library, endClefVisibility) {
    private symbolWidth = 0;
    protected override getContainerContentWidth() { return Math.max(super.getContainerContentWidth(), this.symbolWidth); }
    private wordOwners: EngravedWordOwners = new WeakMap();
    private bindWords: ReturnType<typeof identifyEngravedWords>;
    private writtenBeamLevels: WrittenBeamStems = new WeakMap();
    private manualBeamStems = new WeakSet<GraphicalVoiceEntry>();
    override async load(...args: Parameters<OpenSheetMusicDisplay['load']>) {
      if (typeof args[0] === 'string' && getSource?.()?.renderIndex.annotations.some(mark => mark.kind === 'words')) {
        const native = new DOMParser().parseFromString(this.OnXMLRead(args[0]), 'application/xml');
        this.bindWords = identifyEngravedWords(native,this.wordOwners,library.IXmlElement);
        args[0] = native;
      }
      const auto = this.EngravingRules.AutoBeamNotes;
      const flags = getSource?.()?.beamMarks;
      const writtenFlags = flags && [...flags.values()].includes('flag');
      // OSMD prepares its initial graphical notes during load. Start without auto-beam ownership,
      // then register explicit flags before the first layout that draws the score.
      if (writtenFlags) this.EngravingRules.AutoBeamNotes = false;
      try { return await super.load(...args); }
      finally {
        this.bindWords = undefined;
        if (writtenFlags) this.EngravingRules.AutoBeamNotes = auto;
      }
    }
    override updateGraphic() {
      this.bindWords?.(this.Sheet);
      this.bindWords = undefined;
      const source = getSource?.();
      if (source) {
        // The system connector is created before per-staff barlines are drawn.
        if (source.sliced) for (const [column, measure] of this.Sheet.SourceMeasures.entries()) {
          if (!source.index.parts.some(part => source.barlines.has(JSON.stringify([part.id, column]))))
            measure.endingBarStyleEnum = library.SystemLinesEnum.None;
        }
        applyClefVisibility(library, this.Sheet, source.clefVisibility);
        installHarmonySymbols(this.Sheet, source, this.EngravingRules, library);
      }
      const beams = source?.sharedBeams.groups.length
        ? installSharedBeams(this.Sheet, source.sharedBeams, library.Beam, note => {
          const part = note.ParentStaff.ParentInstrument.IdString, entry = note.ParentVoiceEntry;
          const voice = source.voices.get(part)?.get(entry.ParentVoice.VoiceId), at = entry.Timestamp;
          if (voice !== undefined) return beamMarkAddress(part,note.SourceMeasure.measureListIndex,note.ParentStaff.Id,voice,writtenCueClass(source,note),
            new Fraction(at.GetExpandedNumerator(),at.Denominator).mul(4).toFraction());
        }) : [];
      const build = () => withHarmonyLabels(library, captureGlyphs, () => super.updateGraphic());
      if (source?.staffBarlines.size) withStaffAccidentals(library, this.Sheet, source.staffBarlines, build);
      else build();
      prepareSharedBeams(beams, this.EngravingRules);
    }
    override render() {
      this.symbolWidth = 0;
      const calculator = this.GraphicSheet.GetCalculator as unknown as {
        calculateRehearsalMark(measure: SourceMeasure): void;
        prepareMetronomePlacement(measure: VexFlowMeasure, expression: InstantaneousTempoExpression, modifier: StaveModifier, index: number, x: number, y: number): void;
        calculateMeasureNumberPlacement(system: MusicSystem): void;
        calculateMeasureNumberSkyline(system: MusicSystem): void;
      };
      const engine = this, restore: (() => void)[] = [];
      expressions.length = 0;
      const source = getSource?.();
      const figures = source?.figuredBass.length ? installFiguredBass(this, source, library.unitInPixels) : undefined;
      if (figures) restore.push(figures.restore);
      if (figures || source?.renderIndex.annotations.some(mark => mark.kind === 'harmony')) restore.push(installSymbolSpacing(this, library.unitInPixels, figures?.widths));
      if (source?.staffBarlines.size) restore.unshift(installStaffBarlines(this.GraphicSheet, source.staffBarlines, library.unitInPixels));
      if (source && (source.lyricStops.size || source.renderIndex.annotations.some(mark =>
        mark.kind === 'lyric' && (mark.relativeX || mark.relativeY)))) restore.push(installLyricExtends(this,source,library.unitInPixels));
      if (source?.beamMarks.size) for (const row of this.GraphicSheet.MeasureList) for (const measure of row) {
        if (!measure) continue;
        const part = measure.ParentStaff.ParentInstrument.IdString, column = measure.parentSourceMeasure.measureListIndex;
        for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) {
          if (this.manualBeamStems.has(voice)) continue;
          const heads = voice.notes as VexFlowGraphicalNote[];
          // OSMD orders chord heads by pitch. The XML beam belongs to its written carrier.
          const owner = heads.find(head => head.sourceNote.NoteBeam);
          const note = owner ?? heads[0];
          if (!note || note.sourceNote.IsGraceNote) continue;
          const native = note.sourceNote, actual = source.voices.get(part)?.get(native.ParentVoiceEntry.ParentVoice.VoiceId);
          const at = entry.relInMeasureTimestamp;
          if (actual === undefined) continue;
          const mark = source.beamMarks.get(beamMarkAddress(part,column,measure.ParentStaff.Id,actual,writtenCueClass(source,native),new Fraction(at.GetExpandedNumerator(),at.Denominator).mul(4).toFraction()));
          if (!mark) continue;
          this.manualBeamStems.add(voice);
          if (mark === 'flag') {
            const single = new library.Beam();
            single.addNoteToBeam(native);
            (measure as VexFlowMeasure).handleBeam(note,single);
          } else if (owner) this.writtenBeamLevels.set(voice,{owner,levels:mark});
        }
      }
      const mixedMeters = new Map<import('opensheetmusicdisplay').RhythmInstruction, string[]>();
      if (source) for (const row of this.GraphicSheet.MeasureList) {
        const meters = row.filter(measure => measure?.parentSourceMeasure).map(measure => {
          const owner = measure.ParentStaff, column = measure.parentSourceMeasure.measureListIndex;
          const signature = source.timeSignatures.get(JSON.stringify([owner.ParentInstrument.IdString, owner.Id, column]));
          return { owner, signature, parent: measure.parentSourceMeasure };
        });
        if (meters.every(value => value.signature === undefined)) continue;
        const { parent } = meters[0]!, previousPrinted = parent.RhythmPrinted;
        restore.push(() => { parent.RhythmPrinted = previousPrinted; });
        // OSMD can classify both halves of a split bar as pickups. Either can precede a written meter.
        const preceding = this.Sheet.SourceMeasures[parent.measureListIndex - 1];
        if (preceding?.ImplicitMeasure && meters.some(value => value.signature?.visible)) {
          preceding.ImplicitMeasure = false;
          restore.push(() => { preceding.ImplicitMeasure = true; });
        }
        for (const { owner, signature } of meters) {
          const entries = parent.FirstInstructionsStaffEntries, existing = entries[owner.idInMusicSheet];
          const previous = existing?.Instructions;
          const inherited = previous?.find(value => value instanceof library.RhythmInstruction);
          if (!signature && !inherited) continue;
          const entry = existing ?? new library.SourceStaffEntry(undefined as never, owner);
          if (!existing) entries[owner.idInMusicSheet] = entry;
          entry.Instructions = (previous ?? []).filter(value => !(value instanceof library.RhythmInstruction));
          if (signature) {
            const symbol = signature.symbol === 'common' ? library.RhythmSymbolEnum.COMMON : signature.symbol === 'cut' ? library.RhythmSymbolEnum.CUT : library.RhythmSymbolEnum.NONE;
            const rhythm = new library.RhythmInstruction(new library.Fraction(signature.numerator, signature.denominator, 0, false), symbol, signature.groups);
            if (signature.fractions) mixedMeters.set(rhythm, signature.fractions);
            rhythm.PrintObject = signature.visible; rhythm.Parent = entry; entry.Instructions.push(rhythm);
          } else if (inherited && parent.measureListIndex === 0) {
            const rhythm = inherited.clone(); rhythm.PrintObject = false; rhythm.Parent = entry; entry.Instructions.push(rhythm);
          }
          restore.push(() => { if (existing) existing.Instructions = previous!; else entries[owner.idInMusicSheet] = undefined as never; });
        }
      }
      if (source?.separateNumbers) {
        const placement = calculator.calculateMeasureNumberPlacement, skyline = calculator.calculateMeasureNumberSkyline;
        const owners = new Map<GraphicalLabel, StaffLine>();
        calculator.calculateMeasureNumberPlacement = function(system) {
          const seen = new Set<string>();
          for (const line of system.StaffLines) {
            const part = line.ParentStaff.ParentInstrument.IdString;
            if (seen.has(part)) continue;
            seen.add(part);
            for (const measure of line.Measures) {
              if (measure.IsExtraGraphicalMeasure || !measure.parentSourceMeasure) continue;
              const number = source.measureNumbers.get(JSON.stringify([part, measure.parentSourceMeasure.measureListIndex]));
              if (number === undefined) continue;
              const label = new library.GraphicalLabel(new library.Label(number), engine.EngravingRules.MeasureNumberLabelHeight, library.TextAlignmentEnum.LeftBottom, engine.EngravingRules);
              label.SVGClass = 'osmd-measure-number'; label.setLabelPositionAndShapeBorders();
              label.PositionAndShape.Parent = line.PositionAndShape;
              const x = measure.PositionAndShape.RelativePosition.x - label.PositionAndShape.BorderMarginLeft;
              const right = x - label.PositionAndShape.BorderLeft + label.PositionAndShape.BorderRight;
              const y = Math.min(0, line.SkyBottomLineCalculator.getSkyLineMinInRange(x + .5, right - .5));
              label.PositionAndShape.RelativePosition = new library.PointF2D(x, y);
              owners.set(label, line); system.MeasureNumberLabels.push(label);
            }
          }
        };
        calculator.calculateMeasureNumberSkyline = function(system) {
          for (const label of system.MeasureNumberLabels) {
            const line = owners.get(label); if (!line) continue;
            const x = label.PositionAndShape.RelativePosition.x;
            line.SkyBottomLineCalculator.updateSkyLineInRange(x, x - label.PositionAndShape.BorderLeft + label.PositionAndShape.BorderRight, label.PositionAndShape.RelativePosition.y + label.PositionAndShape.BorderMarginTop);
          }
        };
        restore.push(() => { calculator.calculateMeasureNumberPlacement = placement; calculator.calculateMeasureNumberSkyline = skyline; });
      }
      const tempos: DrawnTempo[] = [];
      const placeLabels = source && (captureGlyphs || source.pointLabels.shifted);
      if (placeLabels) {
        // OSMD installs the modifier in the measure containing the printed beat.
        // Its tempo expression still belongs to the source direction.
        const prepare = calculator.prepareMetronomePlacement;
        calculator.prepareMetronomePlacement = function(measure, expression, modifier, index, x, y) {
          prepare.call(this, measure, expression, modifier, index, x, y);
          const draw = modifier.draw;
          modifier.draw = function(stave, ...args) {
            const context = stave.getContext(), group = context.openGroup('score-tempo');
            try {
              const result = draw.call(this, stave, ...args);
              if (group instanceof Element) tempos.push({ element: group, expression, scaleY: staffFrame(measure, source.staffScales).scale });
              return result;
            }
            finally { context.closeGroup(); }
          };
          restore.push(() => { modifier.draw = draw; });
        };
        restore.push(() => { calculator.prepareMetronomePlacement = prepare; });
      }
      if (source?.rehearsalMarks.size) {
        const place = calculator.calculateRehearsalMark;
        calculator.calculateRehearsalMark = function(measure) {
          const marks = source.rehearsalMarks.get(measure.measureListIndex);
          if (!marks) return;
          placeRehearsals(library, engine, measure, marks, (element,ids) => {
            if (captureGlyphs) expressions.push({element,ids});
          }, restore);
        };
        restore.push(() => { calculator.calculateRehearsalMark = place; });
      }
      try {
        if (mixedMeters.size) restore.push(installMixedMeters(library, mixedMeters));
        if (source?.widthFactors.size) applyMeasureWidths(this, source, library.unitInPixels, restore);
        if (source?.tuplets.length) restore.push(installColumnTuplets(this.GraphicSheet, source.staffScales));
        if (source && (source.staffScales.size || source.sharedBeams.groups.length)) restore.push(installStaffSpacing(this.GraphicSheet, source.staffScales, library));
        super.render();
        // Endless editing keeps a dense measure at its measured width and lets the canvas scroll.
        if (source && this.EngravingRules.PageFormat.IsUndefined) {
          const minimum = minimumSymbolWidth(this, library.unitInPixels, figures?.widths);
          if (minimum > super.getContainerContentWidth()) { this.symbolWidth = minimum; expressions.length = tempos.length = 0; super.render(); }
        }
        if (placeLabels) placePointLabels(this, source, library, this.wordOwners, tempos, (element, ids) => {
          if (captureGlyphs) expressions.push({ element, ids });
        });
        if (figures) {
          const glyphs = figures.draw(captureGlyphs);
          if (captureGlyphs) expressions.push(...glyphs);
        }
      } catch (error) { expressions.length = 0; throw error; }
      finally { for (const reset of restore) reset(); }
    }
    protected override createOrRefreshRenderBackend(pageWidth?: number) {
      super.createOrRefreshRenderBackend(pageWidth);
      const drawer = this.Drawer, drawSheet = drawer.drawSheet, written = this.writtenBeamLevels;
      drawer.drawSheet = function (sheet) {
        glyphs.length = 0; declarations.length = 0;
        const restore: (() => void)[] = [], seen = new Set<Drawable>();
        restore.push(installHarmonyDividers(drawer, library));
        function captureDrawing(drawable: { draw(...args: never[]): unknown }, name: string, context: () => ReturnType<Drawable['getContext']>, record: (element: Element) => void, id?: string) {
          const draw = drawable.draw;
          drawable.draw = function (...args) {
            const surface = context(), group = surface.openGroup(name, id);
            try { const result = draw.apply(this, args); if (group instanceof Element) record(group); return result; }
            finally { surface.closeGroup(); }
          };
          restore.push(() => { drawable.draw = draw; });
        }
        function capture(drawable: Drawable, kind: EngravingGlyph['kind'], heads: EngravingGlyph['heads'], details: Pick<EngravingGlyph, 'category' | 'modifier' | 'noteSpan'> = {}) {
          if (seen.has(drawable)) return;
          seen.add(drawable);
          captureDrawing(drawable, `score-${kind}`, () => drawable.getContext(), element => glyphs.push({ element, heads, kind, ...details }), drawable.getAttribute('id'));
        }
        function captureDeclaration(drawable: { draw(...args: never[]): unknown }, info: Omit<DrawnDeclaration, 'element'>, context: () => ReturnType<Drawable['getContext']>) {
          captureDrawing(drawable, 'score-declaration', context, element => declarations.push({ ...info, element }));
        }
        function spanIds(kind: 'pedal' | 'octave-shift', partId: string, staff: number, start: MultiExpression) {
          const source = getSource?.(), interval = source?.intervals[start.SourceMeasureParent.measureListIndex];
          if (!source || !interval) return [];
          const time = interval.start.add(new Fraction(start.Timestamp.GetExpandedNumerator(), start.Timestamp.Denominator).mul(4));
          return source.index.annotations.filter(value => {
            if (value.kind !== kind || value.position.partId !== partId || value.position.staff !== null && value.position.staff !== staff) return false;
            const owner = source.timeline.measureMap.get(JSON.stringify([partId, value.position.measureIndex]));
            return owner && source.timeline.start(owner).add(value.position.offset).equals(time);
          }).map(value => value.id);
        }
        try {
          if (captureGlyphs) {
            // OSMD draws alternating tremolos directly on the SVG backend, outside VexFlow note modifiers.
            const native = drawer as unknown as {
              drawTremoloBetweenTwoNotes(pair: TremoloBetweenNotes, end: VexFlowGraphicalNote, measure: VexFlowMeasure, ordinal: number): number;
            };
            const draw = native.drawTremoloBetweenTwoNotes;
            native.drawTremoloBetweenTwoNotes = function(pair,end,measure,ordinal) {
              const context = measure.getVFStave().getContext() as ReturnType<Drawable['getContext']>;
              const group = context.openGroup('score-tremolo');
              try {
                const next = draw.call(this,pair,end,measure,ordinal);
                if (group instanceof Element) {
                  if (next > ordinal) expressions.push({ element: group, tremolo: pair });
                  else group.remove();
                }
                return next;
              } finally { context.closeGroup(); }
            };
            restore.push(() => { native.drawTremoloBetweenTwoNotes = draw; });
          }
          if (getSource?.()?.beamMarks.size) applyWrittenBeamLevels(sheet,written,restore);
          const systems = captureGlyphs ? sheet.MusicPages.flatMap(page => page.MusicSystems) : [];
          const declarationKinds: Record<string, DrawnDeclaration['kind']> = { clefs: 'clef', keysignatures: 'key-signature', timesignatures: 'time-signature' };
          for (const [index, system] of systems.entries()) for (const line of system.StaffLines) {
            const part = line.ParentStaff.ParentInstrument.IdString, staff = line.ParentStaff.Id;
            for (const measure of line.Measures) {
              // A courtesy measure previews the following system, including across page breaks.
              const parent = measure.IsExtraGraphicalMeasure ? systems[index + 1]?.GraphicalMeasures[0]?.[0]?.parentSourceMeasure : measure.parentSourceMeasure;
              if (!parent) continue;
              const stave = (measure as VexFlowMeasure).getVFStave();
              for (const position of [library.StavePositionEnum.BEGIN, library.StavePositionEnum.END]) {
                for (const modifier of stave.getModifiers(position)) {
                  const kind = declarationKinds[modifier.getCategory()]; if (!kind || kind === 'clef' && endClefVisibility.get(modifier) === false) continue;
                  const begin = position === library.StavePositionEnum.BEGIN;
                  const source = getSource?.(), column = parent.measureListIndex;
                  // A written end clef belongs to this column even when the next opening shares its beat.
                  const offset = begin ? '0' : source && kind === 'clef' ? sectionEndOffset(source, sheet.ParentMusicSheet, column) ?? 'end' : 'end';
                  captureDeclaration(modifier as unknown as StaveModifier, { partId: part, staff, column, kind, offset, inherited: begin && !measure.IsExtraGraphicalMeasure }, () => stave.getContext() as ReturnType<Drawable['getContext']>);
                }
              }
            }
            for (const value of line.OctaveShifts as import('opensheetmusicdisplay').VexFlowOctaveShift[]) {
              const ids = spanIds('octave-shift', part, staff, value.getOctaveShift.ParentStartMultiExpression); if (!ids.length) continue;
              const get = value.getTextBracket;
              value.getTextBracket = function () { const bracket = get.call(this), drawable = bracket as unknown as Drawable; captureDrawing(drawable, 'score-octave', () => drawable.getContext(), element => expressions.push({ element, ids })); return bracket; };
              restore.push(() => { value.getTextBracket = get; });
            }
            for (const value of line.Pedals as VexFlowPedal[]) {
              const ids = spanIds('pedal', part, staff, value.getPedal.ParentStartMultiExpression); if (!ids.length) continue;
              const get = value.getPedalMarking;
              value.getPedalMarking = function () { const marking = get.call(this), drawable = marking as unknown as Drawable; captureDrawing(drawable, 'score-pedal', () => drawable.getContext(), element => expressions.push({ element, ids })); return marking; };
              restore.push(() => { value.getPedalMarking = get; });
            }
          }
          const source = getSource?.(), scales = source?.staffScales;
          for (const staves of sheet.MeasureList) for (const measure of staves) {
            if (!measure) continue;
            if (source?.sliced) {
              const part = measure.ParentStaff.ParentInstrument.IdString, column = measure.parentSourceMeasure.measureListIndex;
              const stave = (measure as VexFlowMeasure).getVFStave();
              const barline = source.barlines.get(JSON.stringify([part, column]));
              stave.setEndBarType(barline ? 1 : 7);
              if (barline) (measure as VexFlowMeasure).addMeasureLine(
                barline.repeat ? library.SystemLinesEnum.DotsThinBold : library.SystemLinesEnumHelper.xmlBarlineStyleToSystemLinesEnum(barline.style),
                library.SystemLinePosition.MeasureEnd,
              );
              if (source.repeatColumns.has(column)) {
                const first = measure.ParentStaffLine.Measures.find(value => !value.IsExtraGraphicalMeasure);
                stave.setBegBarType(source.leftRepeats.has(JSON.stringify([part, column])) ? 4 : first === measure ? 1 : 7);
              }
            }
            if (source?.staffBarlines.size) applyStaffBarlineEnds(measure as VexFlowMeasure, source,
              library.VexFlowConverter.line(library.SystemLinesEnum.SingleThin, library.SystemLinePosition.MeasureEnd));
            if (!captureGlyphs) continue;
            const stave = (measure as VexFlowMeasure).getVFStave();
            const owner = { partId: measure.ParentStaff.ParentInstrument.IdString, staff: measure.ParentStaff.Id, column: measure.parentSourceMeasure.measureListIndex };
            for (const entry of measure.staffEntries) {
              const native = entry as import('opensheetmusicdisplay').VexFlowStaffEntry;
              const time = entry.relInMeasureTimestamp, offset = time.GetExpandedNumerator() * 4 + '/' + time.Denominator;
              if (native.vfClefBefore) captureDeclaration(native.vfClefBefore, { ...owner, kind: 'clef', offset, inherited: false }, () => stave.getContext() as ReturnType<Drawable['getContext']>);
              for (const key of native.vfKeys ?? []) captureDeclaration(key, { ...owner, kind: 'key-signature', offset, inherited: false }, () => stave.getContext() as ReturnType<Drawable['getContext']>);
            }
            for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) for (const note of voice.notes) {
              const vex = (note as VexFlowGraphicalNote).vfnote?.[0] as (VexNote & { getModifiers(): Modifier[] }) | undefined;
              for (const modifier of vex?.getModifiers() ?? []) {
                const category = modifier.getCategory();
                // GraceNoteGroup draws separate written notes with their own selectable heads and stems.
                if (category === 'gracenotegroups') continue;
                capture(modifier, 'modifier', [{ note: modifier.getNote(), index: modifier.getIndex() }], { category, modifier });
              }
            }
            for (const tie of (measure as VexFlowMeasure).vfTies as unknown as Tie[]) {
              const heads = [
                ...(tie.first_note ? tie.first_indices.map(index => ({ note: tie.first_note!, index })) : []),
                ...(tie.last_note ? tie.last_indices.map(index => ({ note: tie.last_note!, index })) : []),
              ];
              const native = tie.getAttribute('type');
              const noteSpan = native === 'TabSlide' ? 'slide' : native === 'TabTie' && tie.text !== undefined ? tabTieKinds.get(tie.text) : undefined;
              capture(tie, 'tie', heads, noteSpan ? { noteSpan } : {});
            }
            for (const tuplet of Object.values(drawnTuplets(measure as VexFlowMeasure)).flat()) {
              if (tuplet) capture(tuplet,'tuplet',tuplet.getNotes().map(note=>({note,index:0})));
            }
          }
          if (scales?.size) prepareStaffSizes(sheet, scales, restore);
          const result = drawSheet.call(this, sheet);
          if (source?.timeSignatures.size) for (const row of sheet.MeasureList) for (const measure of row as VexFlowMeasure[]) {
            if (measure?.vfTies.length) clearMeterTies(measure, source.staffScales, library.unitInPixels);
          }
          if (scales?.size) engraveStaffSizes(sheet, scales, library.unitInPixels);
          return result;
        } catch (error) { glyphs.length = 0; declarations.length = 0; throw error; }
        finally { for (const reset of restore) reset(); drawer.drawSheet = drawSheet; }
      };
    }
  };
}
