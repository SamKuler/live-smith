import { printedBeat } from './position-label.js';
import { hasAnnotationContent, type ScoreAnnotation } from './annotation-types.js';
import type { indexMusicXml } from './index.js';
import type { projectNotation } from './project-notation.js';
import type { HiddenLayoutWord, ScoreDocumentView, ScoreLayoutWord } from './types.js';
import { parseMusicXml } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type Projection = ReturnType<typeof projectNotation>;
type Word = Extract<ScoreAnnotation,{kind:'words'}>;

export const wordKey = (ref: ScoreLayoutWord) => JSON.stringify([ref.sourceId, ref.annotationId]);

/** Resolve words on their native source, including those outside every occurrence window. */
export function layoutWordLookup(source: (() => Index) | Projection) {
  const sourceIds = typeof source === 'function' ? undefined : new Set(source.sources.map(item => item.id));
  const cache = new Map<string | undefined, { words: Map<string,Word>; index: Index }>();
  return ({sourceId, annotationId}: ScoreLayoutWord) => {
    if (sourceIds ? sourceId === undefined || !sourceIds.has(sourceId) : sourceId !== undefined) return;
    let native = cache.get(sourceId);
    if (!native) {
      const index = typeof source === 'function' ? source() : source.sourceNativeIndex(sourceId!).index;
      const words = new Map<string,Word>();
      for (const mark of index.view.annotations) {
        if (mark.kind === 'words' && hasAnnotationContent(mark) && !index.annotations.ambiguousIds.has(mark.id)) words.set(mark.id,mark);
      }
      native = {words, index};
      cache.set(sourceId,native);
    }
    const mark = native.words.get(annotationId);
    if (mark) return {mark, index:native.index};
  };
}

export function layoutWordOrigin(id: string, project?: Projection): ScoreLayoutWord | undefined {
  if (!project) return {annotationId:id};
  const node = project.sourceNode(id);
  if (node) return {sourceId:node.sourceId, annotationId:node.localId};
}

export function layoutWordView(xml: string, refs: readonly ScoreLayoutWord[], lookup: ReturnType<typeof layoutWordLookup>, project?: Projection): ScoreDocumentView['layoutWords'] {
  if (!project && !refs.length) return;
  const hidden = new Map<string,HiddenLayoutWord>();
  for (const ref of refs) {
    const native = lookup(ref);
    if (!native) continue;
    const {text, position:{partId, measureIndex, offset}} = native.mark;
    const partName = native.index.view.parts.find(part => part.id === partId)?.name || partId;
    hidden.set(wordKey(ref), {ref, text, partName, measureIndex, offset, positionLabel:printedBeat(native.index, {...native.mark.position, staff:native.mark.position.staff ?? 1}), displayIds:[]});
  }
  const visible: [string,ScoreLayoutWord][] = [];
  for (const word of Array.from(parseMusicXml(xml,true).getElementsByTagNameNS(null,'words'))) {
    const id = word.getAttribute('id');
    if (!id) continue;
    const ref = layoutWordOrigin(id,project);
    if (!ref) continue;
    const item = hidden.get(wordKey(ref));
    if (item) item.displayIds.push(id);
    else if (project && lookup(ref)) visible.push([id,ref]);
  }
  if (hidden.size || visible.length) return {hidden:[...hidden.values()], ...(visible.length ? {visible:Object.fromEntries(visible)} : {})};
}
