import type { IXmlElement, MusicSheet } from 'opensheetmusicdisplay';
import { XML_NAMESPACE } from '../../../score/xml.js';

// A part layout can hide the leading run without moving the remaining words.
export type EngravedWordOwners = WeakMap<object, { anchor: string; ids: string[] }>;

/** OSMD reads words in one direction-type as a run and carries the first word's
 * xml:lang onto the native expression, including words classified as tempo.
 * Tag this renderer's private input and restore its language before layout. */
export function identifyEngravedWords(document: Document, owners: EngravedWordOwners, XmlElement: typeof IXmlElement) {
  const runs = new Map<string,{ ids:string[]; first:Element; language:string | null }>();
  for (const type of document.getElementsByTagNameNS(null,'direction-type')) {
    const words = Array.from(type.children).filter(node => !node.namespaceURI && node.localName === 'words');
    const first = words[0];
    if (!first) continue;
    const ids = words.flatMap(word => {
      const id = word.getAttribute('id');
      return id && new XmlElement(word, 'words').value ? [id] : [];
    });
    const tag = 'x-lsword-' + runs.size;
    runs.set(tag,{ids,first,language:first.getAttributeNS(XML_NAMESPACE,'lang')});
    first.setAttributeNS(XML_NAMESPACE,'xml:lang',tag);
  }
  if (!runs.size) return;
  return (sheet:MusicSheet) => {
    function restore(expression:{language?:string}) {
      const run = expression.language && runs.get(expression.language);
      if (!run) return;
      owners.set(expression, { anchor: run.first.getAttribute('id')!, ids: run.ids });
      if (run.language === null) delete expression.language;
      else expression.language = run.language;
    }
    for (const measure of sheet.SourceMeasures) {
      for (const groups of measure.StaffLinkedExpressions) for (const group of groups)
        for (const entry of group.EntriesList) restore(entry.expression);
      for (const group of measure.TempoExpressions) for (const entry of group.EntriesList) restore(entry.Expression);
    }
    for (const {first,language} of runs.values()) {
      if (language === null) first.removeAttributeNS(XML_NAMESPACE,'lang');
      else first.setAttributeNS(XML_NAMESPACE,'xml:lang',language);
    }
  };
}
