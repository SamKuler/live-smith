import { clefEngraver } from '../notation/clef-engraving.js';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { selectionEngraver, type EngravingGlyph } from './engraving-ownership.js';
import { prepareScoreEngraving } from './binding.js';

let renderQueue = Promise.resolve();
export type ScoreSymbolFocus = string | { modifier: string } | { annotation: string };

/** Palette graphics use the same music renderer as the score, with a decorative SVG result. */
export function createScoreSymbolPreview(xml: string, focus?: ScoreSymbolFocus) {
  const element = document.createElement('span');
  element.className = 'score-symbol-art';
  let disposed = false, scheduled = false, intersects = typeof window.IntersectionObserver !== 'function';
  let resolve!: () => void, reject!: (error: unknown) => void;
  const ready = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
  const render = async () => {
    if (disposed) return;
    const library = await import('opensheetmusicdisplay');
    if (disposed) return;
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-100000px;top:0;width:180px;pointer-events:none';
    host.setAttribute('aria-hidden', 'true'); host.inert = true; document.body.append(host);
    let renderer: OpenSheetMusicDisplay | undefined;
    try {
      const glyphs: EngravingGlyph[] = [];
      const source = typeof focus === 'object' && 'annotation' in focus ? prepareScoreEngraving(xml) : undefined;
      const Engraver = typeof focus === 'object'
        ? selectionEngraver(library, { glyphs, getSource: () => source, captureGlyphs: !source })
        : clefEngraver(library);
      renderer = new Engraver(host, {
        backend: 'svg', autoResize: false, autoBeam: true, disableCursor: true, drawingParameters: 'compacttight',
        drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false,
        drawPartNames: false, drawPartAbbreviations: false, drawMeasureNumbers: false,
        defaultColorMusic: '#eeeeee', colorStemsLikeNoteheads: true, pageFormat: 'Endless',
      });
      renderer.setLogLevel('error');
      renderer.EngravingRules.PageBackgroundColor = 'transparent';
      renderer.EngravingRules.StaffLineColor = '#888888';
      renderer.EngravingRules.RenderMultipleRestMeasures = false;
      renderer.EngravingRules.TabRhythmRendered = true;
      await renderer.load(source?.xml ?? xml);
      if (disposed) return;
      renderer.render();
      const svg = host.querySelector('svg');
      if (!svg) return;
      let bounds: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'> = svg.getBBox();
      const target = typeof focus === 'object' && 'modifier' in focus ? glyphs.find(glyph => glyph.category === focus.modifier)?.element
        : focus ? svg.querySelector<SVGGraphicsElement>(typeof focus === 'string' ? focus : focus.annotation) : undefined;
      const matrix = svg.getScreenCTM();
      if (target && matrix) {
        const box = target.getBoundingClientRect(), point = svg.createSVGPoint();
        point.x = box.left; point.y = box.top; const start = point.matrixTransform(matrix.inverse());
        point.x = box.right; point.y = box.bottom; const end = point.matrixTransform(matrix.inverse());
        bounds = { x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y };
        const staffLines = focus === '.vf-clef'
          ? Array.from(target.closest('.vf-measure')?.querySelector('.vf-stave')?.children ?? []).filter((shape): shape is SVGGraphicsElement => {
            if (!(shape instanceof SVGGraphicsElement)) return false;
            const box = shape.getBBox();
            return box.width > 0 && box.height === 0;
          }) : [];
        // Keep the engraved staff as a line-position reference; the viewBox clips its length.
        for (const line of staffLines) {
          const box = line.getBoundingClientRect(); point.x = box.left; point.y = box.top;
          const top = point.matrixTransform(matrix.inverse()).y;
          const bottom = Math.max(bounds.y + bounds.height, top);
          bounds.y = Math.min(bounds.y, top); bounds.height = bottom - bounds.y;
        }
        if (staffLines.length) { bounds.x -= 4; bounds.width += 8; }
        const retained = [target, ...staffLines];
        for (const shape of svg.querySelectorAll<SVGElement>('*')) {
          if (!retained.some(keep => shape === keep || shape.contains(keep) || keep.contains(shape)) && !shape.closest('defs')) shape.remove();
        }
      }
      if (bounds.width > 0 && bounds.height > 0) svg.setAttribute('viewBox', `${bounds.x - 2} ${bounds.y - 2} ${bounds.width + 4} ${bounds.height + 4}`);
      svg.removeAttribute('width'); svg.removeAttribute('height');
      svg.removeAttribute('id');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
      for (const shape of svg.querySelectorAll('[id]')) shape.removeAttribute('id');
      for (const shape of svg.querySelectorAll<SVGElement>('[fill], [stroke]')) {
        if (shape.getAttribute('fill') === '#eeeeee') shape.setAttribute('fill', 'currentColor');
        if (shape.getAttribute('stroke') === '#eeeeee') shape.setAttribute('stroke', 'currentColor');
      }
      element.replaceChildren(svg.cloneNode(true));
    } finally { renderer?.dispose(); renderer?.clear(); host.remove(); }
  };
  // Hidden categories and collapsed toolbars do not allocate engravers.
  function visible() {
    if (disposed || scheduled || !intersects || !element.isConnected || element.getBoundingClientRect().width <= 0) return;
    scheduled = true; observer?.disconnect(); intersection?.disconnect();
    const job = renderQueue.then(render);
    job.then(resolve, reject); renderQueue = job.catch(() => {});
  }
  const observer = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(visible) : undefined;
  const intersection = typeof window.IntersectionObserver === 'function' ? new window.IntersectionObserver(entries => { intersects = entries.some(entry => entry.isIntersecting); visible(); }) : undefined;
  observer?.observe(element);
  intersection?.observe(element);
  const frame = window.setTimeout(visible, 0);
  return { element, ready, dispose() { disposed = true; observer?.disconnect(); intersection?.disconnect(); window.clearTimeout(frame); element.remove(); resolve(); } };
}
