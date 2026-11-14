/** Translate SVG hex alpha into the rgba syntax understood by svg2pdf. */
export function preparePdfPaint(page: SVGSVGElement): void {
  function convert(value: string): string {
    const match = /^#([\da-f]{4}|[\da-f]{8})$/iu.exec(value.trim());
    if (!match) return value;
    const hex = match[1]!.length === 4 ? [...match[1]!].map(digit => digit + digit).join('') : match[1]!;
    const components = [0, 2, 4, 6].map(index => parseInt(hex.slice(index, index + 2), 16));
    return `rgba(${components[0]}, ${components[1]}, ${components[2]}, ${components[3]! / 255})`;
  }
  for (const element of [page, ...page.querySelectorAll<SVGElement>('*')]) for (const property of ['fill', 'stroke', 'color', 'stop-color']) {
    const attribute = element.getAttribute(property);
    if (attribute !== null) element.setAttribute(property, convert(attribute));
    const style = element.style.getPropertyValue(property);
    if (style) element.style.setProperty(property, convert(style), element.style.getPropertyPriority(property));
  }
}
