import type { createLocaleBindings } from './locale-bindings.js';

export const closeIcon = 'M6 6l12 12M18 6 6 18';
export const refreshIcon = 'M20 8a8 8 0 1 0 0 8M20 3v5h-5';
export const removeIcon = 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7m4-7v7';

export function createIconButton(label: string, path: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button action-tooltip';
  button.setAttribute('aria-label', label);
  button.dataset.tooltip = label;
  button.append(createIcon(path));
  return button;
}

export function createIcon(path: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const line = document.createElementNS(svg.namespaceURI, 'path');
  line.setAttribute('d', path);
  svg.append(line);
  return svg;
}

export function createLocalizedIconButton(bindings: ReturnType<typeof createLocaleBindings>, label: () => string, path: string): HTMLButtonElement {
  const button = createIconButton(label(), path);
  bindings.attribute(button, 'aria-label', label);
  bindings.attribute(button, 'data-tooltip', label);
  return button;
}

export function createCloseButton(bindings: ReturnType<typeof createLocaleBindings>, label: () => string): HTMLButtonElement {
  return createLocalizedIconButton(bindings, label, closeIcon);
}
