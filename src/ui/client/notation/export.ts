import type { MidiPianoRollData } from '../midi-piano-roll.js';
import { StaffScoreError, type StaffScoreGrid } from '../../../score/projection/score.js';
import { completeScore } from '../../../score/projection/complete.js';
export { completeScore } from '../../../score/projection/complete.js';
import { scoreMusicXml, type ScoreView } from '../../../score/projection/musicxml.js';
import { prepareGuitarNotation } from '../../../score/projection/guitar.js';
import { throwIfAborted } from '../../../runtime/cancellation.js';
import { prepareScoreEngraving } from '../score/binding.js';
import { preparePdfText } from './pdf-text.js';

export interface ScoreExportOptions { view: ScoreView; grid: StaffScoreGrid; format: 'pdf' | 'svg' | 'musicxml' }
export type ScoreFileFormat = ScoreExportOptions['format'] | 'midi';
export interface ScoreFile { name: string; format: ScoreFileFormat; bytes: Uint8Array }
export const scoreMediaTypes = { pdf: 'application/pdf', svg: 'image/svg+xml', musicxml: 'application/vnd.recordare.musicxml+xml', midi: 'audio/midi' } as const;
export const isScoreView = (view: string): view is ScoreView => view === 'staff' || view === 'guitar-tab';
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export function scoreFileName(title: string, format: ScoreFileFormat): string {
  const clean = [...title.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').replace(/^[. ]+|[. ]+$/g, '')].slice(0, 100).join('') || 'MIDI';
  return `${clean}.${format === 'midi' ? 'mid' : format}`;
}

let exporting = false;
export async function createScoreFile(data: MidiPianoRollData, options: ScoreExportOptions, title: string, signal?: AbortSignal): Promise<ScoreFile> {
  return exportDocument(async () => {
    const guitarPositions = options.view === 'guitar-tab' ? prepareGuitarNotation(data) : undefined;
    const score = await completeScore(data, options, signal);
    return scoreMusicXml(score, { view: options.view, ...(guitarPositions ? { guitarPositions } : {}), title });
  }, options.format, title, false, signal);
}

/** Export the complete canonical document, including its authored metadata and annotations. */
export function createMusicXmlScoreFile(xml: string, format: ScoreExportOptions['format'], title: string, signal?: AbortSignal): Promise<ScoreFile> {
  return exportDocument(async () => xml, format, title, true, signal);
}

async function exportDocument(source: () => Promise<string>, format: ScoreExportOptions['format'], title: string, fullDocument: boolean, signal?: AbortSignal): Promise<ScoreFile> {
  if (exporting) throw new StaffScoreError('A score export is already in progress.');
  exporting = true;
  let engine: import('opensheetmusicdisplay').OpenSheetMusicDisplay | undefined, host: HTMLDivElement | undefined;
  try {
    throwIfAborted(signal);
    const xml = await source();
    let bytes: Uint8Array;
    if (format === 'musicxml') bytes = new TextEncoder().encode(xml);
    else {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
      throwIfAborted(signal);
      host = document.createElement('div');
      // Measurable offscreen layout keeps print dimensions independent of the visible preview.
      host.style.cssText = 'position:fixed;left:-100000px;top:0;width:794px;background:#fff;color:#111;pointer-events:none';
      host.setAttribute('aria-hidden', 'true'); host.inert = true; document.body.append(host);
      engine = new OpenSheetMusicDisplay(host, { backend: 'svg', autoResize: false, disableCursor: true, autoBeam: true,
        drawTitle: fullDocument, drawSubtitle: fullDocument, drawComposer: fullDocument, drawLyricist: fullDocument, drawPartNames: fullDocument,
        drawPartAbbreviations: fullDocument, drawMeasureNumbers: true, pageFormat: 'A4_P',
        defaultColorMusic: '#111111', colorStemsLikeNoteheads: true, defaultFontFamily: 'helvetica' });
      engine.setLogLevel('error');
      engine.EngravingRules.PageBackgroundColor = '#ffffff'; engine.EngravingRules.StaffLineColor = '#222222';
      engine.EngravingRules.MinimumDistanceBetweenSystems = 5;
      engine.EngravingRules.MinSkyBottomDistBetweenSystems = 3;
      engine.EngravingRules.TabRhythmRendered = true; engine.EngravingRules.AutoBeamTabs = true; engine.EngravingRules.TabTimeSignatureRendered = true;
      if (!fullDocument) engine.EngravingRules.RenderXMeasuresPerLineAkaSystem = 4;
      await engine.load(fullDocument ? prepareScoreEngraving(xml).xml : xml); throwIfAborted(signal); engine.render();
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
        documentSvg.setAttribute('width', String(width)); documentSvg.setAttribute('height', String(height));
        documentSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);
        const description = document.createElementNS(ns, 'title'); description.textContent = title; documentSvg.append(description);
        const paper = document.createElementNS(ns, 'rect'); paper.setAttribute('width', String(width)); paper.setAttribute('height', String(height));
        paper.setAttribute('fill', '#ffffff'); documentSvg.append(paper);
        let y = 0;
        for (const page of pages) {
          const copy = page.cloneNode(true) as SVGSVGElement; copy.setAttribute('x', '0'); copy.setAttribute('y', String(y));
          documentSvg.append(copy); y += page.height.baseVal.value;
        }
        bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(documentSvg));
      } else {
        const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')]);
        throwIfAborted(signal);
        const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
        pdf.setProperties({ title, creator: 'Live Smith' });
        for (const [index, page] of pages.entries()) {
          throwIfAborted(signal); if (index) pdf.addPage('a4', 'portrait');
          await preparePdfText(page, pdf, signal);
          await svg2pdf(page, pdf, { x: 0, y: 0, width: 210, height: 297, loadExternalStyleSheets: false, loadImages: /^data:image\/png;base64,/ });
          await nextTask();
        }
        bytes = new Uint8Array(pdf.output('arraybuffer'));
      }
    }
    throwIfAborted(signal);
    return { name: scoreFileName(title, format), format, bytes };
  } finally { engine?.dispose(); host?.remove(); exporting = false; }
}
