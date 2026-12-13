import type { GraphicalLabel, GraphicalMusicPage, MusicSystem, OpenSheetMusicDisplay, SourceMeasure, SourceStaffEntry, VexFlowMeasure } from 'opensheetmusicdisplay';
import { sectionEndOffset, type ScoreEngravingSource } from '../score/binding.js';
import { SCORE_CLEF_NOTATION } from '../../../score/clefs.js';
import { minimumInkWidth } from '../score/engraving-ownership.js';
import { uiMessage } from '../../../i18n/ui-message.js';
import { ScoreError } from '../../../score/types.js';
import { scorePageTenths, type ScorePageGeometry } from '../../../score/layouts.js';

/** OSMD uses ten drawing units per staff space for all of its page and system settings. */
export function applyPageGeometry(engine: OpenSheetMusicDisplay, page: ScorePageGeometry) {
  const rules = engine.EngravingRules, spaces = (mm: number) => scorePageTenths(mm, page.staffSize) / 10;
  engine.Sheet.pageWidth = spaces(page.width);
  rules.PageHeight = spaces(page.height);
  rules.PageLeftMargin = spaces(page.margins.left);
  rules.PageRightMargin = spaces(page.margins.right);
  rules.PageTopMargin = spaces(page.margins.top);
  rules.PageBottomMargin = spaces(page.margins.bottom);
}

export function firstColumn(system: MusicSystem) {
  return system.GraphicalMeasures[0]![0]!.parentSourceMeasure.measureListIndex;
}

/** OSMD reserves one title line, and centers it on the paper. Measure the actual
 * credit rows before pagination and use the same printable column as the systems. */
function pageCredits(engine: OpenSheetMusicDisplay, library: typeof import('opensheetmusicdisplay')) {
  const sheet = engine.GraphicSheet, rules = engine.EngravingRules;
  const left = rules.PageLeftMargin, width = engine.Sheet.pageWidth - left - rules.PageRightMargin;
  const headers = [sheet.Title, sheet.Subtitle, ...sheet.FirstPageCreditWords].filter(label => label?.TextLines?.length);
  const authors = [sheet.Lyricist, sheet.Composer].filter(label => label?.TextLines?.length);
  for (const label of [...headers, ...authors, sheet.Copyright]) {
    if (label?.PositionAndShape.Size.width > width) {
      label.Label.fontHeight *= width / label.PositionAndShape.Size.width;
      label.setLabelPositionAndShapeBorders();
    }
  }
  const positions = new Map<GraphicalLabel, number>();
  let top = rules.PageTopMargin;
  function row(labels: GraphicalLabel[]) {
    for (const label of labels) positions.set(label, top - label.PositionAndShape.BorderTop);
    top += Math.max(...labels.map(label => label.PositionAndShape.Size.height)) + rules.SheetMinimumDistanceBetweenTitleAndSubtitle;
  }
  for (const label of headers) row([label]);
  const names = authors.reduce((total, label) => total + label.PositionAndShape.MarginSize.width, 0);
  if (names > width) for (const label of authors) row([label]);
  else if (authors.length) row(authors);

  const reserved = rules.RenderTitle ? rules.TitleTopDistance + rules.SheetTitleHeight + rules.TitleBottomDistance : 0;
  return {
    extra: Math.max(0, top - rules.PageTopMargin - reserved),
    place() {
      for (const label of sheet.MusicPages[0]!.Labels) {
        const box = label.PositionAndShape, alignment = label.Label.textAlignment;
        box.RelativePosition.x = left + (library.TextAlignment.IsRight(alignment) ? width :
          library.TextAlignment.IsCenterAligned(alignment) ? width / 2 : 0);
        box.RelativePosition.y = positions.get(label) ?? box.RelativePosition.y;
        box.setAbsolutePositionFromParent();
      }
    },
  };
}

export function sectionBreaks(engine: OpenSheetMusicDisplay, source: ScoreEngravingSource, library: typeof import('opensheetmusicdisplay')) {
  const starts = new Set<SourceMeasure>(), endClefs = new Map<SourceStaffEntry, SourceStaffEntry | null>();
  const { SourceMeasures, Staves } = engine.Sheet;
  for (const [column, measure] of SourceMeasures.entries()) {
    const end = sectionEndOffset(source, engine.Sheet, column);
    if (end === undefined) continue;
    starts.add(SourceMeasures[column + 1]!);
    measure.LastInstructionsStaffEntries.forEach((entry, index) => {
      const staff = Staves[index]!, part = staff.ParentInstrument.IdString;
      if (!source.clefVisibility.has(JSON.stringify([part, staff.Id, column + 1, '0']))) return;
      // The reader overwrites the end slot with the next opening clef. Give
      // the drawing pass its own entry while the original updates pitch context.
      endClefs.set(entry, null);
      if (!source.clefVisibility.get(JSON.stringify([part, staff.Id, column, end]))) return;
      const written = source.renderIndex.declarations.findLast(d => d.kind === 'clef' && !d.additional &&
        d.partId === part && d.staff === staff.Id && d.measureIndex === column && d.offset === end);
      if (written?.kind !== 'clef' || !written.value) return;
      const { sign, line } = SCORE_CLEF_NOTATION[written.value.clef];
      const own = new library.SourceStaffEntry(entry.VerticalContainerParent, staff);
      const clef = new library.ClefInstruction(library.ClefEnum[sign], written.value.octaveChange, line);
      clef.Parent = own;
      own.Instructions.push(clef);
      endClefs.set(entry, own);
    });
  }
  return { starts, endClefs };
}

/** OSMD packs measures into systems before it paginates the measured skylines. A width
 * change at an automatic page turn therefore becomes known after that first layout.
 * Keep the first such turn, reflow from there, and draw once, with the final bindings. */
export function renderReflowedPages(engine: OpenSheetMusicDisplay, library: typeof import('opensheetmusicdisplay'),
  geometry: (musicPage: number, firstColumn: number) => ScorePageGeometry, localFirstPage: boolean, sections: ReturnType<typeof sectionBreaks>) {
  const sheet = engine.GraphicSheet, builder = library.MusicSystemBuilder.prototype;
  const build = builder.buildMusicSystems, calculate = sheet.reCalculate;
  const first = geometry(1, 0), turns = new Map<number, { number: number; column: number }>();
  const pages: ScorePageGeometry[] = [];
  let changed = false, credits: ReturnType<typeof pageCredits> | undefined;

  builder.buildMusicSystems = function() {
    if (this['graphicalMusicSheet'] !== sheet) return build.call(this);
    if (sections.starts.size) {
      // Skip the lookahead width and the courtesy measure together. The
      // regular system start still installs every written instruction.
      const begin = this['addBeginInstructions'], extra = this['checkAndCreateExtraInstructionMeasure'], end = this['addInstructionsAtMeasureEnd'];
      this['addBeginInstructions'] = function(measures, first, initial) {
        if (!first && sections.starts.has(measures[0]!.parentSourceMeasure)) return 0;
        return begin.call(this, measures, first, initial);
      };
      this['checkAndCreateExtraInstructionMeasure'] = function(measures) {
        if (!sections.starts.has(measures[0]!.parentSourceMeasure)) extra.call(this, measures);
      };
      this['addInstructionsAtMeasureEnd'] = function(entry, measure, measures) {
        const written = sections.endClefs.get(entry);
        return written === null ? 0 : end.call(this, written ?? entry, measure, measures);
      };
    }
    if (localFirstPage) credits = pageCredits(engine, library);
    const start = this['initMusicSystem'], create = this['createMusicPage'], layout = this.calculateSystemYLayout;
    const width = () => this['getFullPageSystemWidth'](), initial = width();
    const widths: number[] = [];
    let pageNumber = 1, placed = 0;

    this['initMusicSystem'] = function() {
      const fixed = turns.get(widths.length), column = fixed?.column ?? this['measureListIndex'];
      const previous = this['musicSystems'].at(-1);
      if (previous && (fixed || engine.Sheet.SourceMeasures[column]!.printNewPageXml)) {
        previous.breaksPage = true;
        pageNumber = fixed?.number ?? pageNumber + 1;
        applyPageGeometry(engine, geometry(pageNumber, column));
      }
      // buildMusicSystems caches the first width for its fit comparison. Its separate
      // fixed and variable measure widths still drive native stretching and labels.
      const available = width();
      widths.push(available);
      this['currentSystemParams'].currentWidth = initial - available;
      return start.call(this);
    };

    this['createMusicPage'] = function() {
      placed += sheet.MusicPages.at(-1)?.MusicSystems.length ?? 0;
      const system = this['musicSystems'][placed]!;
      const column = firstColumn(system);
      const number = pages.length + 1, paper = geometry(number, column);
      applyPageGeometry(engine, paper);
      if (number === 1 && credits) engine.EngravingRules.PageTopMargin += credits.extra;
      pages.push(paper);
      if (!changed && widths[placed] !== width()) {
        turns.set(placed, { number, column });
        changed = true;
      }
      return create.call(this);
    };
    this.calculateSystemYLayout = function() {
      try { layout.call(this); }
      finally { applyPageGeometry(engine, first); } // first-page credits use these margins
    };
    return build.call(this);
  };
  sheet.reCalculate = function() {
    do {
      pages.length = 0;
      changed = false;
      applyPageGeometry(engine, first);
      calculate.call(this);
    } while (changed);
    credits?.place();
  };
  try { engine.render(); }
  finally {
    sheet.reCalculate = calculate;
    builder.buildMusicSystems = build;
  }
  return pages;
}

/** The native formatter always places the first measure and first system, even
 * when the remaining paper is smaller than their ink. Check the settled layout. */
export function checkPageFit(page: GraphicalMusicPage, paper: ScorePageGeometry, number: number, unit: number) {
  const bottom = scorePageTenths(paper.height - paper.margins.bottom, paper.staffSize) / unit;
  const last = page.MusicSystems.at(-1)!.PositionAndShape;
  const overflow = [last, ...page.Labels.map(label => label.PositionAndShape)]
    .some(box => box.RelativePosition.y + box.BorderBottom > bottom + 1 / unit);
  const crowded = page.MusicSystems.some(system => system.GraphicalMeasures.some(column => {
    const bar = column[0]!;
    const available = bar.PositionAndShape.Size.width - bar.beginInstructionsWidth - bar.endInstructionsWidth;
    return available < bar.minimumStaffEntriesWidth && available < minimumInkWidth(column as VexFlowMeasure[], unit);
  }));
  if (overflow || crowded) throw new ScoreError('invalid-edit', uiMessage(
    'The music does not fit on page {page}. Choose larger paper, smaller margins or a smaller staff size.', { page: number }));
}
