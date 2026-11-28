export const removeScoreRowIcon = 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7m4-7v7';

export function createScoreIconButton(label: string, path: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button action-tooltip';
  button.setAttribute('aria-label', label);
  button.dataset.tooltip = label;
  button.append(createScoreIcon(path));
  return button;
}

export function createScoreIcon(path: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const line = document.createElementNS(svg.namespaceURI, 'path');
  line.setAttribute('d', path);
  svg.append(line);
  return svg;
}
