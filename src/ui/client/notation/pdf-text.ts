import type { jsPDF } from 'jspdf';
import { StaffScoreError } from '../../../score/projection/score.js';
import { throwIfAborted, waitForPromiseWithSignal } from '../../../runtime/cancellation.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const textStyles = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant',
  'font-kerning', 'letter-spacing', 'word-spacing', 'text-anchor', 'dominant-baseline', 'alignment-baseline',
  'baseline-shift', 'direction', 'unicode-bidi', 'writing-mode', 'white-space', 'text-decoration', 'fill', 'fill-opacity',
  'stroke', 'stroke-width', 'stroke-opacity', 'opacity'] as const;

/** jsPDF's own standard-font tables define which complete runs retain PDF text. */
export function standardPdfTextSupported(text: string, pdf: jsPDF): boolean {
  const previous = pdf.getFont();
  pdf.setFont('helvetica', 'normal');
  const font = pdf.getFont();
  pdf.setFont(previous.fontName, previous.fontStyle);
  const unicode = font.metadata.Unicode as {
    widths: Record<number, number>; encoding: Record<string, Record<number, number>>;
  };
  const encoding = unicode.encoding[font.encoding];
  return [...text].every(character => {
    const code = character.codePointAt(0)!;
    return encoding?.[code] !== undefined || (code > 0 && code <= 255 && unicode.widths[code] !== undefined);
  });
}

/** Preserve browser font fallback and shaping for runs outside the PDF standard fonts. */
export async function preparePdfText(page: SVGSVGElement, pdf: jsPDF, signal?: AbortSignal): Promise<void> {
  await waitForPromiseWithSignal(document.fonts.ready, signal);
  for (const text of page.querySelectorAll<SVGTextElement>('text')) {
    throwIfAborted(signal);
    if (standardPdfTextSupported(text.textContent ?? '', pdf)) continue;
    const bounds = text.getBBox();
    if (!bounds.width || !bounds.height) continue;
    const style = getComputedStyle(text);
    // Padding includes font overhangs, combining marks and antialiasing at crop edges.
    const padding = Math.max(parseFloat(style.fontSize), parseFloat(style.strokeWidth)) / 2;
    const x = bounds.x - padding, y = bounds.y - padding;
    const width = bounds.width + padding * 2, height = bounds.height + padding * 2;
    const matrix = text.getCTM()!;
    const pageWidth = page.viewBox.baseVal.width || page.width.baseVal.value;
    const pixelsPerUnit = 600 * (pdf.internal.pageSize.getWidth() / 25.4) / pageWidth;
    const scale = pixelsPerUnit * Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d));
    const pixelWidth = Math.ceil(width * scale), pixelHeight = Math.ceil(height * scale);
    // Keep allocation proportional to one run. Oversized authored text fails explicitly.
    if (pixelWidth > 16384 || pixelHeight > 16384 || pixelWidth * pixelHeight > 16_777_216) {
      throw new StaffScoreError('The score text is too large to export. Reduce its font size and try again.');
    }
    const copy = text.cloneNode(true) as SVGTextElement;
    const copies = [copy, ...copy.querySelectorAll<SVGElement>('*')];
    for (const [index, original] of [text, ...text.querySelectorAll<SVGElement>('*')].entries()) {
      const target = copies[index]!;
      const computed = getComputedStyle(original);
      for (const property of textStyles) target.style.setProperty(property, computed.getPropertyValue(property));
    }
    copy.removeAttribute('transform');
    const imageSvg = document.createElementNS(svgNamespace, 'svg');
    imageSvg.setAttribute('width', String(pixelWidth)); imageSvg.setAttribute('height', String(pixelHeight));
    imageSvg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
    imageSvg.setAttribute('preserveAspectRatio', 'none'); imageSvg.append(copy);
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(imageSvg))}`;
    try { await waitForPromiseWithSignal(image.decode(), signal); }
    catch (error) {
      if (signal?.aborted) { image.removeAttribute('src'); throw error; }
      throw new StaffScoreError('The score text could not be rendered for PDF. Try again.');
    }
    throwIfAborted(signal);
    const canvas = document.createElement('canvas'); canvas.width = pixelWidth; canvas.height = pixelHeight;
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new StaffScoreError('The score text could not be rendered for PDF. Try again.');
      context.drawImage(image, 0, 0);
      const replacement = document.createElementNS(svgNamespace, 'image');
      replacement.setAttribute('x', String(x)); replacement.setAttribute('y', String(y));
      replacement.setAttribute('width', String(width)); replacement.setAttribute('height', String(height));
      replacement.setAttribute('preserveAspectRatio', 'none');
      replacement.setAttribute('href', canvas.toDataURL('image/png'));
      if (text.hasAttribute('transform')) replacement.setAttribute('transform', text.getAttribute('transform')!);
      text.replaceWith(replacement);
    } finally { canvas.width = 0; canvas.height = 0; }
  }
}
