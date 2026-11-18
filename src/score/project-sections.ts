import type Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { createDirection } from './annotation-xml.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { rational } from './rhythm-time.js';
import { ScoreError } from './types.js';
import { appendElement, child } from './xml.js';

import { sectionMarkId, sectionDirectionId, type ScoreSection } from './section-mark.js';

export function scoreSection(value: unknown): ScoreSection {
  if (!isPlainJsonObject(value) || !isSafeStorageId(value.id) || typeof value.at !== 'string' ||
      typeof value.text !== 'string' || !value.text.trim() || value.text.length > 256 || /[\u0000-\u001f\u007f]/u.test(value.text)) {
    throw new ScoreError('invalid-edit', 'Choose a section name of up to 256 characters and a project beat.');
  }
  const at = rational(value.at);
  if (at.compare(0) < 0) throw new ScoreError('invalid-edit','Choose a project beat at or after zero.');
  return { id:value.id, at:at.toFraction(), text:value.text.trim() };
}

/** The section belongs to the project; the top score part carries its standard MusicXML direction. */
export function writeProjectSections(xml: Document, sections: readonly ScoreSection[], locate: (at:Fraction)=>{at:Fraction;partId?:string}) {
  const index = indexMusicXml(xml), clock = measureTimeline(index);
  for (const section of sections) {
    const point = locate(rational(section.at));
    const candidates=point.partId ? [point.partId] : index.view.parts.map(part=>part.id);
    const target=candidates.map(id=>clock.locate(id,point.at)).find(position=>position.kind==='measure');
    if (target?.kind !== 'measure') throw new ScoreError('invalid-edit','The section position is outside the written project.');
    const direction = createDirection(xml,{ partId:target.measure.partId, measureIndex:target.measure.measureIndex, offset:target.offset.toFraction(), staff:null, voice:null },'above');
    direction.setAttribute('id',sectionDirectionId(section.id)); direction.setAttribute('system','only-top');
    const mark = appendElement(child(direction,'direction-type')!,'rehearsal',section.text);
    mark.setAttribute('id',sectionMarkId(section.id));
  }
}
