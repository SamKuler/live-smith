import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';

/** A sealed passage contains only local notation and instrument definitions.
 * Hide other parts only when this part's native bars still reach the shared onsets. */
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
  for (const part of childElements(root, 'part')) if (part.getAttribute('id') !== partId) root.removeChild(part);
  for (const declaration of childElements(list, 'score-part'))
    if (declaration.getAttribute('id') !== partId) list.removeChild(declaration);
  return serializeMusicXml(document);
}
