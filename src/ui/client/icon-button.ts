import type { createLocaleBindings } from './locale-bindings.js';

export const closeIcon = 'M6 6l12 12M18 6 6 18';
export const refreshIcon = 'M20 8a8 8 0 1 0 0 8M20 3v5h-5';
export const removeIcon = 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7m4-7v7';
export const editIcon = 'm16 3 5 5-12 12H4v-5z M13 6l5 5';

const rowIcons = {
  remove: removeIcon,
  view: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  manage: 'M3 7h7m4 0h7M3 17h3m4 0h11M14 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM10 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  disable: 'M12 3v9M6.5 5.5a9 9 0 1 0 11 0',
  revoke: 'M3 3l18 18M11 6l2-2a5 5 0 0 1 7 7l-2 2M6 11l-2 2a5 5 0 0 0 7 7l2-2M8 16l3-3M13 11l3-3',
  rotate: 'M19 7a8 8 0 1 0 1 9M19 3v4h-4M9 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 12h7m-2 0v2',
};

export function createRowAction(icon: keyof typeof rowIcons, label: string, onClick: () => void): HTMLButtonElement {
  const button = createIconButton(label, rowIcons[icon]);
  button.classList.add('row-action');
  if (icon === 'remove') button.classList.add('danger-action');
  button.addEventListener('click', onClick);
  return button;
}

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
