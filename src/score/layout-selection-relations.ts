import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml } from './index.js';
import { spansIn, spanKey } from './note-span-relations.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';
import { appendElement, child, childElements } from './xml.js';

function removeMark(mark:Element) {
  let parent=mark.parentElement;
  parent?.removeChild(mark);
  while (parent && ['direction-type','notations','ornaments','technical','articulations'].includes(parent.localName!) &&
    !childElements(parent).length && !parent.textContent?.trim() && Array.from(parent.attributes).every(a=>a.name==='id')) {
    const next=parent.parentElement;
    next?.removeChild(parent);
    parent=next;
  }
  if (parent?.localName==='direction' && !child(parent,'direction-type')) {
    if (!child(parent,'sound') && !child(parent,'listening')) parent.parentNode?.removeChild(parent);
    else {
      const type=appendElement(parent,'direction-type');
      parent.insertBefore(type,parent.firstChild);
      appendElement(type,'other-direction').setAttribute('print-object','no');
    }
  }
}

/** Keep only complete relationships after all affected voices and carriers have been projected. */
export function projectedRelationCleanup(index:ReturnType<typeof indexMusicXml>, root:Element) {
  const {spans,unresolved}=spansIn(index);
  const directionEnds=new Map(index.annotations.endpoints.filter(e=>e.direction).map(e=>[e.view.id,e.element]));
  return ()=>{
    for (const span of spans) {
      if (span.endpoints.filter(e=>e.type!=='continue').every(e=>root.contains(e.element))) continue;
      for (const end of span.endpoints) if (root.contains(end.element)) {
        if (span.kind==='tremolo') {
          throw new ScoreError('invalid-edit',uiMessage('Part {part}, staff {staff}, measure {measure}: {reason}',{part:end.note.view.partId,
            staff:end.note.view.staff,measure:end.note.view.measureIndex+1,reason:uiMessage('Choose both notes of the paired tremolo.')}));
        }
        removeMark(end.element);
      }
      for (const end of span.fixed??[]) removeMark(end.element);
    }
    for (const e of unresolved) if (!root.contains(e.element) && unresolved.some(peer=>root.contains(peer.element) && spanKey(peer)===spanKey(e)))
      throw new ScoreError('invalid-edit',uiMessage('Part {part}, measure {measure}: resolve the ambiguous {mark} endpoints before deleting the staff.',
        {part:e.note.view.partId,measure:e.note.view.measureIndex+1,mark:e.element.localName!}));
    for (const {view} of index.annotations.annotations) if ('startEndpointId' in view && directionEnds.has(view.startEndpointId)) {
      const marks=[view.startEndpointId,...view.continueEndpointIds,view.endEndpointId].map(id=>directionEnds.get(id)!);
      if (!root.contains(marks[0]!) || !root.contains(marks.at(-1)!)) for (const mark of marks) if (root.contains(mark)) removeMark(mark);
    }
  };
}
