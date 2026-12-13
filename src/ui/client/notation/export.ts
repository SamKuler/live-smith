import type { MidiPianoRollData } from '../midi-piano-roll.js';
import { StaffScoreError, type StaffScoreGrid } from '../../../score/projection/score.js';
import { completeScore } from '../../../score/projection/complete.js';
export { completeScore } from '../../../score/projection/complete.js';
import { scoreMusicXml, type ScoreView } from '../../../score/projection/musicxml.js';
import { prepareGuitarNotation } from '../../../score/projection/guitar.js';
import { throwIfAborted, waitForPromiseWithSignal } from '../../../runtime/cancellation.js';
import { prepareScoreEngraving } from '../score/binding.js';
import { selectionEngraver } from '../score/engraving-ownership.js';
import { projectLayoutXml } from '../../../score/layout-xml.js';
import { prependScorePages } from './front-matter.js';
import type { ScoreLayout } from '../../../score/types.js';
import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID, scorePageDimensions } from '../../../score/layouts.js';
import type { ScoreWorkspaceState } from '../../../score/workspace-state.js';
import type { MeasureExcerpt } from '../../../score/measure-excerpt.js';
import { uiMessage } from '../../../i18n/ui-message.js';
import { formatScoreMessage, scoreLayoutChoices } from '../score/labels.js';
import { pageEngravingOptions, renderScorePages } from './layout-rendering.js';
import { preparePdfText } from './pdf-text.js';
import { preparePdfPaint } from './pdf-paint.js';
import { assertScoreXmlExportSize, scoreFileName, type ScoreFile, type ScoreNotationFormat, type ScorePrintView } from '../../../score/export-contracts.js';
import { compressMusicXml } from '../../../score/mxl-export.js';

export interface ScoreExportOptions { view: ScoreView; grid: StaffScoreGrid; format: ScoreNotationFormat }
export const isScoreView = (view: string): view is ScoreView => view === 'staff' || view === 'guitar-tab';
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

let exporting = false;
export async function createScoreFile(data: MidiPianoRollData, options: ScoreExportOptions, title: string, signal?: AbortSignal): Promise<ScoreFile> {
  return exportDocument(async () => {
    const guitarPositions = options.view === 'guitar-tab' ? prepareGuitarNotation(data) : undefined;
    const score = await completeScore(data, options, signal);
    return { xml: scoreMusicXml(score, { view: options.view, ...(guitarPositions ? { guitarPositions } : {}), title }) };
  }, options.format, title, false, signal);
}

/** Export the complete canonical document, including its authored metadata and annotations. */
export function createMusicXmlScoreFile(source: string | ScorePrintView, format: ScoreExportOptions['format'], title: string, signal?: AbortSignal, layout?: ScoreLayout): Promise<ScoreFile> {
  return exportDocument(async () => {
    const view = typeof source === 'string' ? { xml: source } : source;
    if (!layout) return view;
    const printed = projectLayoutXml(view.xml, layout);
    return { xml: printed.xml, ...printed.layout };
  }, format, title, true, signal);
}

export function excerptFileTitle(title: string, range: MeasureExcerpt) {
  return formatScoreMessage(uiMessage('{title} · Bars {first}–{last}', { title, first: range.first + 1, last: range.last + 1 }));
}

export async function createEditorScoreFile(
  title: string, workspace: ScoreWorkspaceState, target: { layoutId?: string | undefined; excerpt?: MeasureExcerpt },
  file: Pick<ScoreFile, 'format' | 'bytes'> | { format: ScoreNotationFormat; view: ScorePrintView }, signal: AbortSignal,
): Promise<ScoreFile> {
  const { layoutId, excerpt } = target;
  const layoutName = layoutId && layoutId !== FULL_SCORE_LAYOUT_ID
    ? scoreLayoutChoices(workspace.layouts ?? []).find(item => item.id === layoutId)?.name : undefined;
  const range = excerpt ? excerptFileTitle('', excerpt) : '';
  const name = scoreFileName(title, file.format, layoutName, range);
  if ('bytes' in file) return { ...file, name };
  return exportDocument(async () => file.view, file.format, title + range, true, signal, name);
}

async function exportDocument(source: () => Promise<ScorePrintView>, format: ScoreExportOptions['format'], title: string, fullDocument: boolean, signal?: AbortSignal, name = scoreFileName(title, format)): Promise<ScoreFile> {
  if (exporting) throw new StaffScoreError('A score export is already in progress.');
  exporting = true;
  const wait = <T>(operation: Promise<T>) => waitForPromiseWithSignal(operation, signal);
  let engine: import('opensheetmusicdisplay').OpenSheetMusicDisplay | undefined, host: HTMLDivElement | undefined;
  try {
    throwIfAborted(signal);
    const view = await wait(source());
    const { xml, frontMatter, measureSpacing } = view;
    throwIfAborted(signal);
    let bytes: Uint8Array;
    if (format === 'musicxml' || format === 'mxl') {
      const sourceBytes = new TextEncoder().encode(xml);
      if (format === 'mxl') bytes = compressMusicXml(sourceBytes);
      else { assertScoreXmlExportSize(sourceBytes.byteLength); bytes = sourceBytes; }
    }
    else {
      const library = await wait(import('opensheetmusicdisplay'));
      const { OpenSheetMusicDisplay } = library;
      throwIfAborted(signal);
      host = document.createElement('div');
      // Measurable offscreen layout keeps print dimensions independent of the visible preview.
      host.style.cssText = 'position:fixed;left:-100000px;top:0;width:794px;background:#fff;color:#111;pointer-events:none';
      host.setAttribute('aria-hidden', 'true'); host.inert = true; document.body.append(host);
      const engraving = fullDocument ? prepareScoreEngraving(xml, false, false, measureSpacing) : undefined;
      const Engine = engraving ? selectionEngraver(library, { getSource: () => engraving, captureGlyphs: false }) : OpenSheetMusicDisplay;
      engine = new Engine(host, { backend: 'svg', autoResize: false, disableCursor: true, autoBeam: true,
        drawTitle: fullDocument, drawSubtitle: fullDocument, drawComposer: fullDocument, drawLyricist: fullDocument, drawPartNames: fullDocument,
        drawPartAbbreviations: fullDocument, drawMeasureNumbers: true, pageFormat: 'A4_P',
        defaultColorMusic: '#111111', colorStemsLikeNoteheads: true, defaultFontFamily: 'helvetica', ...(engraving ? pageEngravingOptions : {}) });
      engine.setLogLevel('error');
      engine.EngravingRules.PageBackgroundColor = '#ffffff'; engine.EngravingRules.StaffLineColor = '#222222';
      engine.EngravingRules.TabRhythmRendered = true; engine.EngravingRules.AutoBeamTabs = true; engine.EngravingRules.TabTimeSignatureRendered = true;
      if (engraving) {
        engine.EngravingRules.RenderMultipleRestMeasures = true;
        engine.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = false;
      } else {
        engine.EngravingRules.MinimumDistanceBetweenSystems = 5;
        engine.EngravingRules.MinSkyBottomDistBetweenSystems = 3;
        engine.EngravingRules.RenderXMeasuresPerLineAkaSystem = 4;
      }
      await wait(engine.load(engraving?.xml ?? xml, frontMatter?.cover ? '' : undefined)); throwIfAborted(signal);
      const papers = engraving ? renderScorePages(engine, host, view, engraving, library) : undefined;
      if (!papers) engine.render();
      else if (frontMatter) prependScorePages(host, papers, engine, frontMatter, engraving!.index.parts, title);
      const documentTitle = (frontMatter?.cover ? engine.Sheet.TitleString : engraving?.documentInfo.title) || title;
      const pages = [...host.querySelectorAll<SVGSVGElement>('svg')];
      if (!pages.length) throw new StaffScoreError('The score could not be exported. Try again.');
      // SVG permits pt/em sizes; svg2pdf accepts px. Resolve using the browser's
      // actual text metrics before either standalone SVG or PDF serialization.
      for (const page of pages) for (const text of page.querySelectorAll<SVGElement>('text,tspan')) {
        const pixels = getComputedStyle(text).fontSize;
        text.setAttribute('font-size', pixels); text.style.fontSize = pixels;
      }
      if (format === 'svg') {
        const ns = 'http://www.w3.org/2000/svg', documentSvg = document.createElementNS(ns, 'svg');
        const width = Math.max(...pages.map(page => page.width.baseVal.value));
        const height = pages.reduce((sum, page) => sum + page.height.baseVal.value, 0);
        documentSvg.setAttribute('width', papers ? Math.max(...papers.map(paper => paper.width)) + 'mm' : String(width));
        documentSvg.setAttribute('height', papers ? papers.reduce((sum, paper) => sum + paper.height, 0) + 'mm' : String(height));
        documentSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);
        const description = document.createElementNS(ns, 'title'); description.textContent = documentTitle; documentSvg.append(description);
        const background = document.createElementNS(ns, 'rect'); background.setAttribute('width', String(width)); background.setAttribute('height', String(height));
        background.setAttribute('fill', '#ffffff'); documentSvg.append(background);
        let y = 0;
        for (const page of pages) {
          const copy = page.cloneNode(true) as SVGSVGElement;
          copy.setAttribute('x', String((width - page.width.baseVal.value) / 2)); copy.setAttribute('y', String(y));
          documentSvg.append(copy); y += page.height.baseVal.value;
        }
        bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(documentSvg));
      } else {
        // jsPDF caps both page dimensions at 14,400 PostScript points.
        if (papers?.some(paper => Math.max(paper.width, paper.height) > 5080)) {
          throw new StaffScoreError('PDF export supports paper dimensions up to 5080 mm.');
        }
        const [{ jsPDF }, { svg2pdf }] = await wait(Promise.all([import('jspdf'), import('svg2pdf.js')]));
        throwIfAborted(signal);
        const sizes = papers ?? pages.map(() => scorePageDimensions(DEFAULT_SCORE_PAGE));
        const orientation = (paper: typeof sizes[number]) => paper.width > paper.height ? 'landscape' : 'portrait';
        const first = sizes[0]!;
        const pdf = new jsPDF({ orientation: orientation(first), unit: 'mm', format: [first.width, first.height], compress: true });
        pdf.setProperties({ title: documentTitle, creator: 'Live Smith' });
        for (const [index, page] of pages.entries()) {
          throwIfAborted(signal);
          const paper = sizes[index]!;
          if (index) pdf.addPage([paper.width, paper.height], orientation(paper));
          preparePdfPaint(page);
          await preparePdfText(page, pdf, signal);
          throwIfAborted(signal);
          // An in-flight conversion can finish on its own page and PDF after the print host is detached.
          await wait(svg2pdf(page, pdf, { x: 0, y: 0, width: paper.width, height: paper.height, loadExternalStyleSheets: false, loadImages: /^data:image\/png;base64,/ }));
          await wait(nextTask());
        }
        bytes = new Uint8Array(pdf.output('arraybuffer'));
      }
    }
    throwIfAborted(signal);
    return { name, format, bytes };
  } finally { engine?.dispose(); host?.remove(); exporting = false; }
}
