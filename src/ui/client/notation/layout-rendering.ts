import type { ScoreEngravingSource } from '../score/binding.js';
import type { Element } from '@xmldom/xmldom';
import type { OpenSheetMusicDisplay, SvgVexFlowBackend } from 'opensheetmusicdisplay';
import { DEFAULT_SCORE_PAGE, scoreMillimetersPerTenth, scorePageDimensions, scorePageTenths, validateScorePageGeometry, type ScorePageGeometry } from '../../../score/layouts.js';
import { firstPrintPageFields, partsInScoreOrder } from '../../../score/layout-xml.js';
import { measureKey } from '../../../score/measure-timeline.js';
import { applyPageGeometry, checkPageFit, firstColumn, renderReflowedPages, sectionBreaks } from './page-reflow.js';
import { ScoreError, type ScoreDocumentInfo, type ScoreDocumentView, type ScoreFrontMatter, type ScorePageOverride } from '../../../score/types.js';
import { child, childElements, childText, parseMusicXml } from '../../../score/xml.js';

const defaults = DEFAULT_SCORE_PAGE;

function field(element:Element|undefined, name:string):number|undefined {
  const text=element && childText(element,name);
  if (!text?.trim()) return undefined;
  const value=Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** Read page-layout declarations in score order. Sliced measures and split rests
 * retain the column of their original left boundary in the engraving source. */
function pageGeometry(root: Element, columns?: ScoreEngravingSource['measureColumns'], overrides?: ScorePageOverride[]) {
  const settings = child(root, 'defaults'), mmPerTenth = scoreMillimetersPerTenth(root);
  const page = settings && child(settings, 'page-layout'), system = settings && child(settings, 'system-layout');
  const parts = childElements(root, 'part');
  const distance = firstPrintPageFields(parts).get('system-distance');
  const systemTenths = distance === undefined ? field(system, 'system-distance') : Number(distance);
  const shared = { staffSize: mmPerTenth * 40,
    systemDistance: systemTenths === undefined ? defaults.systemDistance : systemTenths * mmPerTenth };
  const native = new Map<number, Element>(), authored = new Map(overrides?.map(item => [item.pageNumber, item]));
  for (const part of partsInScoreOrder(parts)) {
    const partId = part.getAttribute('id')!;
    for (const [index, measure] of childElements(part, 'measure').entries()) {
      if (!columns && index > 0) break;
      for (const print of childElements(measure, 'print')) {
        const layout = child(print, 'page-layout');
        if (!layout) continue;
        const column = columns ? columns.get(measureKey(partId, index))!.left : 0;
        if (!native.has(column)) native.set(column, layout);
      }
    }
  }
  function margins(layout: Element | undefined, number: number) {
    const parity = number % 2 ? 'odd' : 'even';
    const rows = layout && childElements(layout, 'page-margins');
    return rows?.find(row => row.getAttribute('type') === parity)
      ?? rows?.find(row => !row.hasAttribute('type') || row.getAttribute('type') === 'both');
  }
  const fallback = scorePageDimensions(defaults);
  function at(number: number, column?: number): ScorePageGeometry {
    const override = authored.get(number);
    const local = column === undefined ? undefined : native.get(column);
    const here = margins(local, number), global = margins(page, number);
    const length = (name: string, specific: Element | undefined, base: Element | undefined, mm: number) => {
      const value = field(specific, name) ?? field(base, name);
      return value === undefined ? mm : value * mmPerTenth;
    };
    const margin = (side: keyof ScorePageGeometry['margins']) => length(side + '-margin', here, global, defaults.margins[side]);
    const result = override ? { ...shared, ...scorePageDimensions(override), margins: override.margins } : {
      ...shared, width: length('page-width', local, page, fallback.width), height: length('page-height', local, page, fallback.height),
      margins: { top: margin('top'), right: margin('right'), bottom: margin('bottom'), left: margin('left') },
    };
    validateScorePageGeometry(result);
    return result;
  }
  const alternating = !!page && childElements(page, 'page-margins').some(row => ['odd','even'].includes(row.getAttribute('type') ?? ''));
  const localPaper = (number: number, column: number) => authored.has(number) || native.has(column) || alternating;
  return { at, localPaper, variable: Boolean(native.size || authored.size || alternating) };
}

export function resolveScorePageGeometry(xml: string): ScorePageGeometry {
  return pageGeometry(parseMusicXml(xml, 'project-body').documentElement!).at(1, 0);
}

export const pageEngravingOptions = {
  drawingParameters:'default', drawTitle:true, drawSubtitle:true, drawComposer:true, drawLyricist:true,
  drawPartNames:true, drawPartAbbreviations:true, drawMeasureNumbers:true, defaultFontFamily:'helvetica',
  newSystemFromXML:true, newPageFromXML:true,
} as const;

/** Four OSMD spaces span a normal staff, each ten engraving pixels at zoom 1. */
function configureScorePage(engine:OpenSheetMusicDisplay,host:HTMLElement,page:ScorePageGeometry, info: ScoreDocumentInfo & { title: string }, frontMatter?: ScoreFrontMatter) {
  const paperPixels=Math.max(1,Math.round(page.width*pixelsPerMm));
  if (!Number.isFinite(paperPixels)) throw new ScoreError('invalid-edit','Choose a finite paper size.');
  host.style.width=paperPixels+'px';
  const widthPx=host.offsetWidth||paperPixels;
  const heightPx=widthPx/(page.width/page.height), zoom=widthPx/scorePageTenths(page.width,page.staffSize);
  if (!(heightPx>0 && Number.isFinite(heightPx) && zoom>0 && Number.isFinite(zoom))) {
    throw new ScoreError('invalid-edit','Choose a finite page size and staff scale.');
  }
  engine.setCustomPageFormat(page.width,page.height);
  engine.Zoom=zoom;
  applyPageGeometry(engine, page);
  const rules = engine.EngravingRules;
  rules.MinimumDistanceBetweenSystems = scorePageTenths(page.systemDistance, page.staffSize) / 10;
  rules.TabRhythmRendered=true;
  rules.TabBeamsRendered=true;
  rules.AutoBeamTabs=true;
  rules.TupletNumbersInTabs=true;
  rules.TabTimeSignatureRendered=true;
  const credits = !frontMatter?.cover;
  rules.RenderTitle = rules.RenderSubtitle = rules.RenderComposer = rules.RenderLyricist = rules.RenderCopyright = credits;
  const sheet = engine.Sheet;
  const labels = [
    ['TitleString', info.title], ['SubtitleString', info.subtitle], ['ComposerString', info.composers?.join('\n')],
    ['LyricistString', info.lyricists?.join('\n')], ['CopyrightString', info.copyright],
  ] as const;
  // The generic reader resolves one creator per role and may prefer print credits to identification.
  let changed = false;
  for (const [label, value] of labels) if (value && sheet[label] !== value) {
    sheet[label] = value;
    changed = true;
  }
  if (changed) engine.updateGraphic();
}

const pixelsPerMm = 96 / 25.4;

/** Keep the same staff scale on narrower sheets when the widest paper fits the editor. */
export function scorePageScale(host: HTMLElement) {
  const available = host.getBoundingClientRect().width || host.offsetWidth;
  return available ? Math.min(1, available / parseFloat(host.style.width)) : 1;
}

export function setScorePageViewport(svg: SVGSVGElement, page: ScorePageGeometry, scale: number) {
  svg.setAttribute('width', String(page.width * pixelsPerMm * scale));
  svg.setAttribute('height', String(page.height * pixelsPerMm * scale));
  svg.setAttribute('viewBox', `0 0 ${scorePageTenths(page.width, page.staffSize)} ${scorePageTenths(page.height, page.staffSize)}`);
}

export function renderScorePages(engine: OpenSheetMusicDisplay, host: HTMLElement,
  view: Pick<ScoreDocumentView, 'frontMatter' | 'pageOverrides'>, source: ScoreEngravingSource,
  library: typeof import('opensheetmusicdisplay')) {
  const { frontMatter } = view;
  const offset = Number(!!frontMatter?.cover) + (frontMatter?.blankPages ?? 0);
  const root = source.canonical.measures[0]!.element.ownerDocument!.documentElement!;
  const plan = pageGeometry(root, source.measureColumns, view.pageOverrides);
  const leading = Array.from({ length: offset }, (_, index) => plan.at(index + 1));
  const geometry = (number: number, column: number) => plan.at(offset + number, column);
  const first = geometry(1, 0);
  configureScorePage(engine, host, first, source.documentInfo, frontMatter);
  let music: ScorePageGeometry[];
  const sections = sectionBreaks(engine, source, library);
  if (plan.variable || sections.starts.size) {
    music = renderReflowedPages(engine, library, geometry, plan.localPaper(offset + 1, 0), sections);
    for (const [index, page] of engine.GraphicSheet.MusicPages.entries()) {
      const number = offset + page.PageNumber;
      if (plan.localPaper(number, firstColumn(page.MusicSystems[0]!))) checkPageFit(page, music[index]!, number, library.unitInPixels);
    }
  } else {
    engine.render();
    music = engine.GraphicSheet.MusicPages.map(() => first);
  }
  const pages = [...leading, ...music];
  host.style.width = Math.max(...pages.map(item => item.width)) * pixelsPerMm + 'px';
  const scale = scorePageScale(host);
  for (const [index, backend] of engine.Drawer.Backends.entries()) {
    const svg = (backend as SvgVexFlowBackend).getSvgElement() as SVGSVGElement;
    setScorePageViewport(svg, music[index]!, scale);
  }
  return pages;
}
