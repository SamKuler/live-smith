import Fraction from 'fraction.js';
import type { Element as XmlElement } from '@xmldom/xmldom';
import type { OpenSheetMusicDisplay, SourceMeasure, VexFlowMeasure } from 'opensheetmusicdisplay';
import { annotationText } from '../../../score/annotation-index.js';
import { childElements } from '../../../score/xml.js';
import type { DirectionPosition, Placement } from '../../../score/annotation-types.js';

interface TextStyle { family: string; size: string; weight: string; style: string; color: string; decoration: string; dir: string; enclosure: string }
type Run = TextStyle & { text: string };
export interface RehearsalMark {
  position: DirectionPosition; placement: Placement; system: string; ids: string[]; runs: Run[];
  x: number | undefined; y: number | undefined; dx: number; dy: number; align: string; valign: string;
}

function tenths(element: XmlElement, name: string) {
  const value = element.getAttribute(name);
  if (value === null || !value.trim() || !Number.isFinite(Number(value))) return undefined;
  return Number(value) / 10;
}

export function readRehearsalMark(type: XmlElement, position: DirectionPosition, placement: Placement | null): RehearsalMark {
  const direction = type.parentNode as XmlElement, elements = childElements(type, 'rehearsal'), first = elements[0]!;
  const runs: Run[] = [];
  let style: TextStyle = { family: '', size: '', weight: 'bold', style: 'normal', color: '', decoration: '', dir: '', enclosure: 'square' };
  for (const element of elements) {
    const color = element.getAttribute('color');
    const paint = color && /^#[\da-f]{8}$/iu.test(color) ? '#' + color.slice(3) + color.slice(1,3) : color && /^#[\da-f]{6}$/iu.test(color) ? color : style.color;
    const decorations = ['underline','overline','line-through'] as const;
    const decoration = decorations.filter(name => element.hasAttribute(name) ? Number(element.getAttribute(name)) > 0 : style.decoration.split(' ').includes(name)).join(' ');
    const next = { family: element.getAttribute('font-family') ?? style.family, size: element.getAttribute('font-size') ?? style.size,
      weight: element.getAttribute('font-weight') ?? style.weight, style: element.getAttribute('font-style') ?? style.style, color: paint, decoration,
      dir: element.getAttribute('dir') ?? style.dir, enclosure: element.getAttribute('enclosure') ?? style.enclosure };
    const text = annotationText(element);
    if (runs.length && JSON.stringify(next) === JSON.stringify(style)) runs.at(-1)!.text += text;
    else runs.push({ ...next, text });
    style = next;
  }
  return { position, placement: placement ?? 'above', system: direction.getAttribute('system') ?? 'none', ids: elements.map(run => run.getAttribute('id')!), runs,
    x: tenths(first,'default-x'), y: tenths(first,'default-y'), dx: tenths(first,'relative-x') ?? 0, dy: tenths(first,'relative-y') ?? 0,
    align: first.getAttribute('halign') ?? first.getAttribute('justify') ?? 'left', valign: first.getAttribute('valign') ?? 'baseline' };
}

/** An authored direction may cross a temporary engraving cut or an original barline. */
export function rehearsalPosition(position: DirectionPosition, columns: readonly {start: Fraction; end: Fraction}[]): DirectionPosition {
  const origin = columns[position.measureIndex]!;
  const at = origin.start.add(position.offset);
  if (at.equals(origin.start) || at.compare(origin.start)>0 && at.compare(origin.end)<0) return position;
  let lo = 0, hi = columns.length;
  while (lo < hi) { const mid = (lo+hi) >>> 1; if (columns[mid]!.end.compare(at)<=0) lo = mid+1; else hi = mid; }
  const column = Math.min(lo,columns.length-1);
  return { ...position, measureIndex: column, offset: at.sub(columns[column]!.start).toFraction() };
}

const sizes: Record<string, number> = { 'xx-small': 0.6, 'x-small': 0.75, small: 0.89, medium: 1, large: 1.2, 'x-large': 1.5, 'xx-large': 2 };
const polygonSides: Record<string, number> = { triangle: 3, diamond: 4, pentagon: 5, hexagon: 6, heptagon: 7, octagon: 8, nonagon: 9, decagon: 10 };
const svg = 'http://www.w3.org/2000/svg';
function numberAttrs(element: Element, fields: Record<string,number>) { for (const [name, value] of Object.entries(fields)) element.setAttribute(name,String(value)); }

function enclosure(name: string, rect: SVGRectElement, x: number, y: number, width: number, height: number) {
  if (name === 'none') return;
  const cx = x + width/2, cy = y + height/2;
  let shape: SVGElement;
  if (name === 'circle' || name === 'oval') {
    shape = document.createElementNS(svg, name === 'circle' ? 'circle' : 'ellipse');
    numberAttrs(shape, name === 'circle' ? { cx, cy, r: width/2 } : { cx, cy, rx: width/2, ry: height/2 });
  } else if (name === 'bracket' || name === 'inverted-bracket') {
    shape = document.createElementNS(svg,'polyline');
    const top = name === 'bracket' ? y : y+height, bottom = 2*cy-top;
    shape.setAttribute('points', `${x},${bottom} ${x},${top} ${x+width},${top} ${x+width},${bottom}`);
  } else if (polygonSides[name]) {
    shape = document.createElementNS(svg,'polygon');
    const count = polygonSides[name]!;
    shape.setAttribute('points',Array.from({length:count},(_,i) => {
      const angle = i*2*Math.PI/count-Math.PI/2; return (cx+width*Math.cos(angle)/2)+','+(cy+height*Math.sin(angle)/2);
    }).join(' '));
  } else { shape = document.createElementNS(svg,'rect'); numberAttrs(shape,{x,y,width,height}); }
  for (const attr of ['fill','stroke','stroke-width']) if (rect.hasAttribute(attr)) shape.setAttribute(attr,rect.getAttribute(attr)!);
  return shape;
}

interface SectionStave {
  setSection(label: string, yShift: number, xShift: number, fontSize: number): unknown;
  getModifiers(): SectionModifier[]; getModifierXShift(i: number): number; getYForLine(line: number): number;
  getContext(): { openGroup(name: string): SVGGElement | undefined; closeGroup(): void };
}
interface SectionModifier { draw(stave: SectionStave, ...args: unknown[]): unknown }

function metrics(engine: OpenSheetMusicDisplay, mark: RehearsalMark) {
  const rules = engine.EngravingRules, base = rules.RehearsalMarkFontSize;
  const styled = mark.runs.map(run => {
    const size = Number(run.size), points = Number.isFinite(size) && size > 0 ? size : base*(sizes[run.size] ?? 1);
    const family = run.family || rules.VexFlowTextFontFamily || 'sans-serif';
    const width = rules.TextMeasurer.computeTextWidthInCssFont!(run.text, `${run.style} ${run.weight} ${points}pt ${family}`);
    return { ...run, points, family, width };
  });
  type Group = { shape: string; runs: typeof styled; textWidth: number; width: number; height: number };
  const groups: Group[] = [];
  for (const run of styled) {
    let group = groups.at(-1);
    if (!group || group.shape !== run.enclosure) { group = { shape: run.enclosure, runs: [], textWidth:0, width:0, height:0 }; groups.push(group); }
    group.runs.push(run); group.textWidth += run.width;
    group.height = Math.max(group.height,run.points*1.65);
  }
  for (const g of groups) {
    g.width = Math.max(g.textWidth+6,g.height);
    if (g.shape === 'circle' || g.shape === 'oval' || polygonSides[g.shape]) {
      const factor = polygonSides[g.shape] ? Math.SQRT2/Math.cos(Math.PI/polygonSides[g.shape]!) : Math.SQRT2;
      g.width *= factor; g.height *= factor;
    }
    if (g.shape === 'circle' || g.shape === 'square') g.width = g.height = Math.max(g.width,g.height);
  }
  return { groups, width: groups.reduce((sum,g)=>sum+g.width,0), height: Math.max(...groups.map(g=>g.height)) };
}

/** Use VexFlow's stave section at the source staff and reserve its full footprint in that line's layout. */
export function placeRehearsals(library: typeof import('opensheetmusicdisplay'), engine: OpenSheetMusicDisplay, measure: SourceMeasure, marks: RehearsalMark[],
  capture: (element: Element, ids: string[]) => void, restore: (()=>void)[]) {
  const rules = engine.EngravingRules, unit = library.unitInPixels;
  const row = (engine.GraphicSheet.MeasureList[measure.measureListIndex] ?? []).filter(m=>m?.isVisible()) as VexFlowMeasure[];
  type Printed = { mark: RehearsalMark; ids: string[]; origins: Set<string>; system: boolean };
  const byStaff = new Map<VexFlowMeasure, Map<string, Printed[]>>();
  for (const mark of marks) {
    const owner = row.find(m => m.ParentStaff.ParentInstrument.IdString === mark.position.partId && m.ParentStaff.Id === (mark.position.staff ?? 1));
    const targets = mark.system === 'only-top' ? [row[0]] : mark.system === 'also-top' ? [owner,row[0]] : [owner];
    for (const target of new Set(targets)) if (target) {
      const items: Map<string, Printed[]> = byStaff.get(target) ?? new Map(); byStaff.set(target,items);
      const key = JSON.stringify([mark.position.offset,mark.placement,mark.x,mark.y,mark.dx,mark.dy,mark.align,mark.valign,mark.runs]);
      const printed = items.get(key) ?? [], origin = JSON.stringify([mark.position.partId,mark.position.staff ?? 1]);
      const system = mark.system !== 'none' && target === row[0];
      const shared = printed.find(item => (item.system || system) && !item.origins.has(origin));
      if (shared) { shared.ids.push(...mark.ids); shared.origins.add(origin); shared.system ||= system; }
      else printed.push({ mark, ids:[...mark.ids], origins:new Set([origin]), system });
      items.set(key,printed);
    }
  }
  for (const [target, items] of byStaff) for (const {mark,ids} of [...items.values()].flat()) {
    const line = target.ParentStaffLine, skyline = line.SkyBottomLineCalculator, stave = target.getVFStave() as unknown as SectionStave;
    const box = metrics(engine,mark), local = target.PositionAndShape.RelativePosition.x, shift = stave.getModifierXShift(0);
    let x = shift/unit + (rules.RehearsalMarkXOffsetDefault + rules.RehearsalMarkXOffset + (measure.IsSystemStartMeasure ? rules.RehearsalMarkXOffsetSystemStartMeasure : 0))/unit;
    if (mark.x !== undefined) x = mark.x;
    else if (mark.position.offset !== '0') {
      const beat = new Fraction(mark.position.offset).div(4), timestamp = library.Fraction.plus(measure.AbsoluteTimestamp,new library.Fraction(Number(beat.s*beat.n),Number(beat.d)));
      const [anchor, system] = engine.GraphicSheet.calculateXPositionFromTimestamp(timestamp);
      if (system === line.ParentMusicSystem) x = anchor - target.PositionAndShape.AbsolutePosition.x;
    }
    x += mark.dx - (mark.align === 'center' ? box.width/2 : mark.align === 'right' ? box.width : 0)/unit;
    const left = local+x, right = left+box.width/unit, height = box.height/unit, gap = .5;
    let top = mark.placement === 'below' ? Math.max(line.StaffHeight,skyline.getBottomLineMaxInRange(left,right))+gap
      : Math.min(0,skyline.getSkyLineMinInRange(left,right))-height-gap;
    if (mark.y !== undefined) {
      const baseline = height/2 + box.groups[0]!.runs[0]!.points*.43/unit;
      const anchor = mark.valign === 'top' ? 0 : mark.valign === 'middle' ? height/2 : mark.valign === 'bottom' ? height : baseline;
      top = -mark.y - anchor;
    }
    top -= mark.dy;
    if (top < 0) skyline.updateSkyLineInRange(left,right,top-gap);
    if (top+height > line.StaffHeight) skyline.updateBottomLineInRange(left,right,top+height+gap);
    stave.setSection(mark.runs.map(run=>run.text).join(''),0,x*unit-shift,rules.RehearsalMarkFontSize);
    const section = stave.getModifiers().at(-1)!, draw = section.draw;
    section.draw = function(rendered,...args) {
      const context = rendered.getContext(), group = context.openGroup('score-expression');
      try {
        const result = draw.call(this,rendered,...args);
        const native = group?.querySelector<SVGGElement>('.vf-stavesection'), rect = native?.querySelector('rect'), text = native?.querySelector('text');
        if (native && rect && text) {
          const y = rendered.getYForLine(0)+top*unit;
          let left = Number(rect.getAttribute('x')); text.replaceChildren();
          text.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve');
          for (const g of box.groups) {
            const border = enclosure(g.shape,rect,left,y+(box.height-g.height)/2,g.width,g.height);
            if (border) { if (g.runs[0]!.color) border.setAttribute('stroke',g.runs[0]!.color); native.insertBefore(border,text); }
            let pen = left+(g.width-g.textWidth)/2;
            for (const run of g.runs) {
              const span = document.createElementNS(svg,'tspan'); span.textContent=run.text;
              numberAttrs(span,{x:run.dir.startsWith('r') ? pen+run.width : pen,y:y+box.height/2+run.points*.43});
              span.setAttribute('font-family',run.family); span.setAttribute('font-size',run.points+'pt'); span.setAttribute('font-weight',run.weight); span.setAttribute('font-style',run.style);
              if (run.color) span.setAttribute('fill',run.color);
              if (run.decoration) span.setAttribute('text-decoration',run.decoration);
              if (run.dir) { span.setAttribute('direction',run.dir.startsWith('r')?'rtl':'ltr'); span.setAttribute('unicode-bidi',run.dir.endsWith('o')?'bidi-override':'embed'); }
              text.append(span); pen+=run.width;
            }
            left+=g.width;
          }
          rect.remove(); capture(group!,ids);
        }
        return result;
      } finally { context.closeGroup(); }
    };
    restore.push(()=>{section.draw=draw;});
  }
}
