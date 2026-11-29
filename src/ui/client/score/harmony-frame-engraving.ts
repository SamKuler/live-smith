import { FretLabelPosition, Shape, SVGuitarChord, type Finger } from 'svguitar';
import { frameBarres, type HarmonyFrame } from '../../../score/harmony-frame.js';

const ns = 'http://www.w3.org/2000/svg';
const fontFamily = 'Arial';
// SVGuitar lays out each chart in a 400-unit coordinate system.
const chartWidth = 400;
const openDiameter = .6, fingerDiameter = .65, stroke = .075;

function textMetrics(size: number, alignment: CanvasTextAlign) {
  const context = document.createElement('canvas').getContext('2d')!;
  context.font = `${size}px ${fontFamily}`;
  context.textAlign = alignment;
  return (text: string) => context.measureText(text);
}

function indicatorSpacing(strings: number, fingers: Finger[], spacing: number, size: number) {
  const sideMargin = spacing / 2;
  let measure: ReturnType<typeof textMetrics> | undefined;
  const row = fingers.filter(([, fret]) => fret === 'x' || fret === 0).sort(([a], [b]) => b - a)
    .map(([string, , value]) => {
      const options = typeof value === 'string' ? { text: value } : value;
      const strokeWidth = options?.strokeWidth ?? spacing * stroke;
      // SVGuitar centers the text over the circle or cross and hides either shape with a zero stroke.
      const radius = strokeWidth ? (spacing * openDiameter + strokeWidth) / 2 : 0;
      if (!options?.text) return { string, left: radius, right: radius };
      const { width, actualBoundingBoxLeft, actualBoundingBoxRight } = (measure ??= textMetrics(size, 'center'))(options.text);
      return { string, left: Math.max(radius, width / 2, actualBoundingBoxLeft), right: Math.max(radius, width / 2, actualBoundingBoxRight) };
    });
  if (!row.length) return { distance: spacing, margin: sideMargin };
  const gutter = spacing * .15;
  let distance = spacing;
  for (let i = 1; i < row.length; i++) {
    const a = row[i - 1]!, b = row[i]!;
    distance = Math.max(distance, (a.right + b.left + gutter) / (a.string - b.string));
  }
  const first = row[0]!, last = row.at(-1)!;
  const margin = Math.max(sideMargin, first.left + gutter / 2 - (strings - first.string) * distance,
    last.right + gutter / 2 - (last.string - 1) * distance);
  return { distance, margin };
}

/** Keep short fingerings on their dots and reserve a string cell for wider ink. */
function sizeFrettedLabels(fingers: Finger[], spacing: number, size: number) {
  const labels = new Map<string, { width: number; height: number }>();
  const diameter = spacing * fingerDiameter, padding = spacing * stroke;
  let distance = spacing, fretHeight = spacing * 1.15;
  const measure = textMetrics(size, 'center');
  for (const finger of fingers) {
    const [, fret, text] = finger;
    if (typeof fret !== 'number' || fret <= 0 || typeof text !== 'string') continue;
    const ink = measure(text);
    const halfWidth = Math.max(ink.width / 2, ink.actualBoundingBoxLeft, ink.actualBoundingBoxRight);
    const halfHeight = (ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent) / 2;
    if (Math.hypot(halfWidth, halfHeight) <= diameter / 2) continue;
    const width = Math.max(diameter, 2 * (halfWidth + padding));
    const height = Math.max(diameter, 2 * (halfHeight + padding));
    labels.set(text, { width, height });
    finger[2] = { text, shape: Shape.SQUARE };
    distance = Math.max(distance, width + 2 * padding);
    fretHeight = Math.max(fretHeight, height + 2 * padding);
  }
  return { labels, distance, fretHeight };
}

function frameHorizontalBounds(root: SVGSVGElement, gutter: number) {
  const markers = [...root.querySelectorAll<SVGRectElement>('rect.barre, rect.finger-square')].map(rect => {
    const x = Number(rect.getAttribute('x')), halfStroke = Number(rect.getAttribute('stroke-width')) / 2;
    return { left: x - halfStroke, right: x + Number(rect.getAttribute('width')) + halfStroke,
      first: rect.classList.contains('barre-fret-0') || rect.classList.contains('finger-fret-0') };
  });
  const bodyLeft = Math.min(0, ...markers.map(box => box.left));
  const bodyRight = Math.max(chartWidth, ...markers.map(box => box.right));
  const label = root.querySelector<SVGTextElement>('.fret-position');
  const firstMarkers = markers.filter(box => box.first);
  if (!label?.textContent?.trim()) return { left: bodyLeft, right: bodyRight };
  const onRight = label.getAttribute('text-anchor') !== 'end';
  const x = Number(label.getAttribute('x'));
  const spans = [...label.querySelectorAll('tspan')];
  const measure = textMetrics(parseFloat(label.getAttribute('font-size')!), onRight ? 'left' : 'right');
  const metrics = (spans.length ? spans : [label]).map(element => measure(element.textContent!));
  const near = Math.max(0, ...metrics.map(value => onRight ? value.actualBoundingBoxLeft : value.actualBoundingBoxRight));
  const far = Math.max(...metrics.map(value => Math.max(value.width, onRight ? value.actualBoundingBoxRight : value.actualBoundingBoxLeft)));
  const shift = !firstMarkers.length ? 0 : onRight
    ? Math.max(0, Math.max(...firstMarkers.map(box => box.right)) + gutter + near - x)
    : Math.min(0, Math.min(...firstMarkers.map(box => box.left)) - gutter - near - x);
  if (shift) {
    for (const element of [label, ...spans]) if (element.hasAttribute('x'))
      element.setAttribute('x', String(Number(element.getAttribute('x')) + shift));
  }
  // SVGuitar mirrors a fret label's overflow across both edges. Reserve only its printed side.
  const left = Math.min(bodyLeft, x + shift - (onRight ? near : far));
  const right = Math.max(bodyRight, x + shift + (onRight ? far : near));
  root.querySelector('.top-left')?.setAttribute('cx', String(left));
  root.querySelector('.top-right')?.setAttribute('cx', String(right));
  return { left, right };
}

function positionFrameText(root: SVGSVGElement, size: number, gutter: number) {
  const measure = textMetrics(size, 'center');
  let top = root.viewBox.baseVal.y;
  for (const text of root.querySelectorAll<SVGTextElement>('text[dominant-baseline="central"]')) {
    const ink = measure(text.textContent!);
    const center = Number(text.getAttribute('y'));
    let baseline = center + (ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2;
    // SVGuitar emits an annotated open string's circle immediately after its text.
    const marker = text.nextElementSibling;
    if (text.classList.contains('string-text') && marker?.classList.contains('open-string')) {
      const radius = Number(marker.getAttribute('r')) + Number(marker.getAttribute('stroke-width')) / 2;
      baseline = center - radius - gutter - ink.actualBoundingBoxDescent;
      top = Math.min(top, baseline - ink.fontBoundingBoxAscent - gutter);
    }
    // SVG and PDF both position alphabetic baselines explicitly, including reversed-out finger numbers.
    text.removeAttribute('dominant-baseline');
    text.setAttribute('y', String(baseline));
  }
  return top;
}

/** Convert the SVGuitar diagram and its measured bounds to staff spaces before OSMD lays out the score. */
export function engraveHarmonyFrame(frame: HarmonyFrame, color: string, paper: string, interactive: boolean) {
  const first = frame.firstFret?.value ?? 1, position = (fret: number) => fret === 0 ? 0 : fret - first + 1;
  const pairs = frameBarres(frame), played = new Set(frame.notes.map(note => note.string));
  const mark = frame.unplayed === 'x' || played.size === frame.strings ? undefined : frame.unplayed;
  const fingers: Finger[] = frame.notes.flatMap((note): Finger[] => {
    if (note.barre && !note.fingering) return [];
    return [note.fingering ? [note.string, position(note.fret), note.fingering] : [note.string, position(note.fret)]];
  });
  for (let string = 1; string <= frame.strings; string++) if (!played.has(string) && frame.unplayed !== '') {
    fingers.push(mark ? [string, 'x', { text: mark, strokeWidth: 0 }] : [string, 'x']);
  }
  const host = document.createElement('div');
  const spacing = chartWidth / frame.strings;
  const textSize = spacing * .53;
  const indicators = indicatorSpacing(frame.strings, fingers, spacing, textSize);
  const fretted = sizeFrettedLabels(fingers, spacing, textSize);
  const distance = Math.max(indicators.distance, fretted.distance), margin = indicators.margin;
  const diagramWidth = distance * (frame.strings - 1) + 2 * margin;
  // Map the wider diagram into SVGuitar's coordinate space while preserving heights and glyph sizes.
  const unit = chartWidth / diagramWidth, stringRatio = spacing / distance;
  const chart = new SVGuitarChord(host).configure({
    strings: frame.strings, frets: frame.frets, tuning: [], position: first === 1 && frame.firstFret?.text ? 2 : first,
    fretLabelFormat: () => frame.firstFret?.text ?? String(first),
    fretLabelPosition: frame.firstFret?.location === 'right' ? FretLabelPosition.RIGHT : FretLabelPosition.LEFT,
    fontFamily, color, fingerColor: color, fingerTextColor: paper || 'white',
    sidePadding: margin / diagramWidth, fretSize: fretted.fretHeight / distance, fingerSize: fingerDiameter * stringRatio,
    emptyStringIndicatorSize: openDiameter * stringRatio, strokeWidth: spacing * stroke * unit,
    nutWidth: spacing * .15 * unit, fingerTextSize: textSize * unit, fretLabelFontSize: spacing * .7 * unit,
  }).chord({ fingers, barres: pairs.map(({ start, stop }) => ({ fromString: start.string, toString: stop.string, fret: position(start.fret) })) });
  chart.draw();
  const root = host.querySelector('svg')!, view = root.viewBox.baseVal;
  // SVGuitar emits each finger's shape immediately before its label at the same cell center.
  for (const rect of root.querySelectorAll<SVGRectElement>('rect.finger-square')) {
    const label = fretted.labels.get(rect.nextElementSibling!.textContent!)!;
    const width = label.width * unit, height = label.height * unit;
    const x = Number(rect.getAttribute('x')), y = Number(rect.getAttribute('y'));
    rect.setAttribute('x', String(x + (Number(rect.getAttribute('width')) - width) / 2));
    rect.setAttribute('y', String(y + (Number(rect.getAttribute('height')) - height) / 2));
    rect.setAttribute('width', String(width)); rect.setAttribute('height', String(height));
    const corner = String(spacing * stroke * unit);
    rect.setAttribute('rx', corner); rect.setAttribute('ry', corner);
  }
  const { left, right } = frameHorizontalBounds(root, spacing * stroke * unit);
  const top = positionFrameText(root, textSize * unit, spacing * stroke * unit);
  const width = right - left, height = view.y + view.height - top;
  // A 2.5-space pitch gives a 6.6 pt fingering on a 7 mm staff. Wider diagrams reserve more score space.
  const scale = 2.5 / (spacing * unit);
  const group = document.createElementNS(ns, 'g');
  group.classList.add('score-harmony-frame');
  if (interactive) {
    // Enclose the reserved diagram, including open circles and spaces between strings and frets.
    const target = document.createElementNS(ns, 'rect');
    target.setAttribute('x', String(left)); target.setAttribute('y', String(top));
    target.setAttribute('width', String(width)); target.setAttribute('height', String(height));
    target.setAttribute('fill', 'none'); target.setAttribute('stroke', 'none'); target.setAttribute('pointer-events', 'all');
    group.append(target);
  }
  group.append(...Array.from(root.childNodes));
  return { group, width: width * scale, height: height * scale, scale, originX: left, originY: top };
}
