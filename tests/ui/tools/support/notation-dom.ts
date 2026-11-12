import type { JSDOM } from 'jsdom';

/** Deterministic text metrics for SVG notation behavior tests; layout needs a real browser. */
export function installNotationDom(window: JSDOM['window']): void {
  const root = window.document.documentElement;
  for (const [name, value] of Object.entries({ '--color-text': '#f2f2f2', '--color-accent': '#ff9f1a', '--color-canvas': '#292929', '--color-border-hover': '#686868' })) {
    if (!window.getComputedStyle(root).getPropertyValue(name).trim()) root.style.setProperty(name, value);
  }
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      font: '12px serif',
      measureText: (text: string) => {
        const width = [...String(text)].length * 8;
        return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
          actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3,
          fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 };
      },
    }),
  });
}
