import { randomUUID } from 'node:crypto';
import type { Attr, Element } from '@xmldom/xmldom';
import { ScoreError } from './types.js';
import { clearXmlIdentity, xmlReferenceTokens, type XmlReferenceToken, xmlAddressOwners, XML_NAMESPACE } from './xml.js';

const elements = (root: Element) => [root, ...Array.from(root.getElementsByTagName('*'))];

/** Keep links between the declarations inherited in a single add-part edit. */
export class InheritedPartDeclarations {
  private readonly copies: { source: Element; copy: Element }[] = [];

  copy(source: Element, copy = source.cloneNode(true) as Element): Element {
    this.copies.push({ source, copy });
    return copy;
  }

  finish(root: Element): void {
    const scopes = this.copies.map(({ source, copy }) => ({ source, nodes: elements(copy) }));
    const copiedNodes = scopes.flatMap(scope => scope.nodes);
    const references: { node: Element; attribute: Attr; tokens: XmlReferenceToken[]; scope: number }[] = [];
    for (const [index, scope] of scopes.entries()) {
      for (const node of scope.nodes) for (const attribute of Array.from(node.attributes)) {
        const tokens = xmlReferenceTokens(node, attribute);
        if (tokens.length) references.push({ node, attribute, tokens, scope: index });
      }
    }
    const originalAddresses = xmlAddressOwners(references.length ? scopes.flatMap(scope => elements(scope.source)) : []);
    const internal = references.flatMap(ref => {
      const tokens = ref.tokens.filter(token => originalAddresses.has(token.id));
      return tokens.length ? [{ ...ref, tokens }] : [];
    });
    const copiedAddresses = xmlAddressOwners(internal.length ? copiedNodes : []);
    const scopeAddresses = internal.length ? scopes.map(scope => xmlAddressOwners(scope.nodes)) : [];
    for (const node of copiedNodes) clearXmlIdentity(node);
    if (!internal.length) return;

    const documentAddresses = xmlAddressOwners(elements(root));
    function copiedAddress(scope: number, id: string): string {
      const original = originalAddresses.get(id);
      // A meter can be inherited more than once. Its own links belong to that particular copy.
      const target = original && scopes[scope]!.source.contains(original) ? scopeAddresses[scope]!.get(id) : copiedAddresses.get(id);
      if (!original || original !== documentAddresses.get(id) || !target)
        throw new ScoreError('unsupported-musicxml', 'This MusicXML reference needs a unique destination in the copied material.');
      const namespace = original.getAttributeNS(XML_NAMESPACE, 'id') === id ? XML_NAMESPACE : null;
      let address = target.getAttributeNS(namespace, 'id');
      if (!address) {
        address = `ls-copy-${randomUUID()}`;
        target.setAttributeNS(namespace, namespace ? 'xml:id' : 'id', address);
      }
      return address;
    }
    for (const { node, attribute, tokens, scope } of internal) {
      const pieces: string[] = [];
      let end = 0;
      for (const token of tokens) {
        const address = copiedAddress(scope, token.id);
        pieces.push(attribute.value.slice(end, token.start), attribute.localName === 'href' ? encodeURIComponent(address) : address);
        end = token.end;
      }
      pieces.push(attribute.value.slice(end));
      node.setAttributeNS(attribute.namespaceURI, attribute.name, pieces.join(''));
    }
  }
}
