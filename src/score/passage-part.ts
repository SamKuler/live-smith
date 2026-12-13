import { indexMusicXml } from './index.js';
import { carryLayoutDirections, globalDirectionMark } from './layout-directions.js';
import { measureTimeline } from './measure-timeline.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';

/** The isolated part must reach the shared bar starts and every carried marking. */
export function passagePartXml(xml: string, partId: string): string | undefined {
  const document = parseMusicXml(xml, true),
    root = document.documentElement!,
    list = child(root, 'part-list')!;
  const index = indexMusicXml(document),
    shared = measureTimeline(index);
  const bars = index.measures.filter((bar) => bar.partId === partId);
  if (!bars.length) return;
  const local = measureTimeline({ measures: bars });
  if (bars.some((bar) => !shared.start(bar).equals(local.start(bar)))) return;
  if (local.scoreEnd.compare(shared.scoreEnd) < 0) {
    for (const { element, measure, view } of index.annotations.directions) {
      if (measure.partId === partId || shared.start(measure).add(view.position.offset).compare(local.scoreEnd) < 0) continue;
      const system = element.getAttribute('system');
      if (system === 'only-top' || system === 'also-top' ||
        childElements(element, 'direction-type').some(type => childElements(type).some(mark => globalDirectionMark(mark, element)))) return;
    }
  }
  carryLayoutDirections(document, new Set([partId]));
  for (const part of childElements(root, 'part')) if (part.getAttribute('id') !== partId) root.removeChild(part);
  for (const declaration of childElements(list, 'score-part'))
    if (declaration.getAttribute('id') !== partId) list.removeChild(declaration);
  return serializeMusicXml(document);
}
