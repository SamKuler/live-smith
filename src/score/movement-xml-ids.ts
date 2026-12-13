import type { Element } from '@xmldom/xmldom';
import { rewriteReferences } from './measure-declarations.js';
import { ScoreError } from './types.js';
import { child, childElements, childText, definesXmlId, directText, XML_NAMESPACE, xmlAddressOwners, xmlReferenceTokens } from './xml.js';

export function incompatibleParts(): never {
  throw new ScoreError('invalid-edit', 'Join movements with matching parts, staves and instruments in the same order.');
}

function invalidReference(): never {
  throw new ScoreError('invalid-edit', 'Resolve ambiguous or missing MusicXML references before joining movements.');
}

/** Compare playback declarations independently of generated IDs, whitespace and display formatting. */
function orchestration(part: Element, address: (id: string) => string) {
  const pitched = childElements(part,'score-instrument'), patches = childElements(part,'midi-instrument');
  const programs = new Set(patches.filter(p => child(p,'midi-program') || child(p,'midi-unpitched')).map(p=>p.getAttribute('id')));
  const defined = pitched.some(p => childText(p,'instrument-name')?.trim() || child(p,'instrument-sound')) || programs.size;
  function field(node: Element): unknown {
    const attrs = Array.from(node.attributes).filter(a => !a.namespaceURI && a.name !== 'id')
      .map(a => [a.name, a.value]).sort();
    const id = node.getAttribute('id');
    const named = node.localName === 'score-instrument' && (programs.has(id) || child(node,'instrument-sound'));
    const children = childElements(node).filter(n => n.localName !== 'instrument-abbreviation' && !(named && n.localName === 'instrument-name'));
    return [node.localName, id && address(id), attrs, directText(node).trim(), children.map(field)];
  }
  return JSON.stringify([defined ? null : childText(part,'part-name')?.trim(), childElements(part)
    .filter(n => !n.namespaceURI && ['player','score-instrument','midi-instrument','midi-device'].includes(n.localName!)).map(field)]);
}

function declarations(left: Element, right: Element) {
  const list = (root: Element) => childElements(child(root,'part-list')!, 'score-part');
  const first = list(left), second = list(right);
  if (first.length !== second.length) incompatibleParts();
  const ids = new Map<string,string>(), partIds = new Map<string,string>();
  for (const [i, part] of second.entries()) {
    const target = first[i]!;
    partIds.set(part.getAttribute('id')!,target.getAttribute('id')!);
    ids.set(part.getAttribute('id')!,target.getAttribute('id')!);
    for (const name of ['score-instrument','player','midi-instrument']) {
      const incoming = childElements(part,name), retained = childElements(target,name);
      if (incoming.length !== retained.length) incompatibleParts();
      for (const [j, source] of incoming.entries()) {
        const id = source.getAttribute('id'), alias = retained[j]!.getAttribute('id');
        if (!id || !alias || ids.has(id) && ids.get(id) !== alias) incompatibleParts();
        ids.set(id,alias);
      }
    }
    if (orchestration(part,id => ids.get(id) ?? id) !== orchestration(target,id => id)) incompatibleParts();
  }
  return { ids, partIds };
}

/** Resolve every retained address before rewriting references, including forward and cross-part links. */
export function remapMovementIds(left: Element, right: Element) {
  const { ids, partIds } = declarations(left,right);
  const leftNodes = [left,...Array.from(left.getElementsByTagName('*'))];
  const occupied = xmlAddressOwners(leftNodes), incoming = xmlAddressOwners([right,...Array.from(right.getElementsByTagName('*'))]);
  for (const owners of [occupied,incoming]) for (const owner of owners.values()) if (!owner) invalidReference();
  const reserved = new Set(occupied.keys());
  for (const node of leftNodes) for (const attr of Array.from(node.attributes))
    for (const {id} of xmlReferenceTokens(node,attr)) reserved.add(id);

  const bodies = childElements(right,'part'), retained = childElements(left,'part');
  const nodes = bodies.flatMap(body => Array.from(body.getElementsByTagName('*')));
  let serial = 0;
  function allocate(id: string) {
    if (ids.has(id)) invalidReference();
    let alias = id;
    if (reserved.has(id)) {
      do { alias = 'ls-movement-' + ++serial; } while (reserved.has(alias) || incoming.has(alias) || ids.has(alias));
    }
    ids.set(id,alias);
    return alias;
  }
  for (const [i, part] of bodies.entries()) {
    const target = retained[i]!;
    if (partIds.get(part.getAttribute('id')!) !== target.getAttribute('id')) incompatibleParts();
    const xmlId = part.getAttributeNS(XML_NAMESPACE,'id');
    if (xmlId) {
      const existing = target.getAttributeNS(XML_NAMESPACE,'id');
      if (existing) ids.set(xmlId,existing);
      else target.setAttributeNS(XML_NAMESPACE,'xml:id',allocate(xmlId));
    }
  }
  for (const id of xmlAddressOwners(nodes).keys()) allocate(id);
  const address = (id: string) => ids.get(id) ?? invalidReference();
  for (const node of nodes) {
    const id = node.getAttribute('id'), xmlId = node.getAttributeNS(XML_NAMESPACE,'id');
    if (id && definesXmlId(node)) node.setAttribute('id',address(id));
    if (xmlId) node.setAttributeNS(XML_NAMESPACE,'xml:id',address(xmlId));
    rewriteReferences(node,address,true);
  }
  return {ids,partIds};
}
