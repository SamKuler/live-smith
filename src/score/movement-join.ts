import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { independentNavigation } from './movement-xml-navigation.js';
import { nativePitchView, projectPitchView } from './layout-pitch.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureDeclarations, restoreMeasureDefaults, restoreStaffEntry, writtenStaffDetails, writeMeasureSetup } from './measure-declarations.js';
import { measureTimeline } from './measure-timeline.js';
import { incompatibleParts, remapMovementIds } from './movement-xml-ids.js';
import { bindWrittenChannels, repeatWrittenControls, writtenControls, type WrittenChannelSource } from './project-written-controls.js';
import { restoreInheritedDivisions } from './rhythm-xml.js';
import { ScoreError, type ScorePitchView } from './types.js';
import { captureReferenceTargets } from './xml-bookmarks.js';
import { appendElement, child, childElements, copyWithInheritedNamespaces, parseMusicXml, serializeMusicXml } from './xml.js';

function movement(xml: string, pitchView?: ScorePitchView) {
  let document = parseMusicXml(xml);
  if (pitchView && nativePitchView(document.documentElement!) !== pitchView) {
    const converted = projectPitchView(xml,pitchView);
    if ('soundingPitchOverrides' in converted) incompatibleParts();
    document = parseMusicXml(converted.xml);
  }
  const index = indexMusicXml(document), clock = measureTimeline(index);
  const byPart = Map.groupBy(index.measures, measure => measure.partId);
  const parts = index.view.parts.map(part => byPart.get(part.id) ?? []);
  if (parts.some(part=>!part.length))
    throw new ScoreError('invalid-edit', 'Complete the missing measures in each part before joining movements.');
  const controls = writtenControls(index.measures,clock);
  return { document, root: document.documentElement!, parts, clock, controls, notes: index.notes };
}

function firstMusic(measure: Element) {
  return childElements(measure).find(node => !['print','link','bookmark'].includes(node.localName!) &&
    !(node.localName === 'barline' && node.getAttribute('location') === 'left')) ?? null;
}

function openMovement(previous: IndexedScoreMeasure[], following: IndexedScoreMeasure[], first: Element) {
  const start = measureDeclarations(following,0,true), end = measureDeclarations(previous,previous.length);
  if (measureDeclarations(previous,0,true).staves !== start.staves) incompatibleParts();
  first.removeAttribute('non-controlling');
  let print = child(first,'print');
  if (!print) {
    print = first.ownerDocument!.createElement('print');
    first.insertBefore(print,first.firstChild);
  }
  if (print.getAttribute('new-page') !== 'yes') print.setAttribute('new-system','yes');
  const setup = first.ownerDocument!.createElement('attributes');
  restoreMeasureDefaults(setup,end,start);
  restoreStaffEntry(setup,previous.at(-1)!.contexts.at(-1)!.staffSetups,writtenStaffDetails(following[0]!,true));
  if (setup.firstChild) {
    first.insertBefore(setup,firstMusic(first));
    writeMeasureSetup(setup,childElements(setup));
  }
}

/** Join two native, independent scores without unfolding their measures or regenerating notes. */
export function joinMovementXml(left: string, right: string) {
  const a = movement(left), b = movement(right,nativePitchView(a.root));
  const {ids,partIds} = remapMovementIds(a.root,b.root);
  const checkRoute = independentNavigation(a,b);
  const channelResets = new Set<Element>(), sources = new Map<string,WrittenChannelSource>();
  for (const [i, previous] of a.parts.entries()) {
    const following = b.parts[i]!, last = previous.at(-1)!, opening = following[0]!;
    if (a.clock.groupIndex(last) !== a.clock.groups.length-1)
      throw new ScoreError('invalid-edit', 'Complete the missing measures in each part before joining movements.');
    const part = last.element.parentElement!;
    restoreInheritedDivisions(opening);
    for (const measure of following) if (!measure.element.hasAttribute('number'))
      measure.element.setAttribute('number',String(measure.measureIndex+1));
    for (const node of Array.from(opening.element.parentElement!.childNodes))
      part.appendChild(node.nodeType === 1 ? copyWithInheritedNamespaces(node as Element,part) : a.document.importNode(node,false));
    const first = childElements(part,'measure')[previous.length]!;
    const references = captureReferenceTargets(a.root,{subtrees:[first,last.element]});
    openMovement(previous,following,first);
    if (!childElements(last.element,'barline').some(b=>(b.getAttribute('location') ?? 'right') === 'right'))
      appendElement(appendElement(last.element,'barline'),'bar-style','light-heavy');
    const entry = last.entries.at(-1);
    repeatWrittenControls(part,first,[last.element], {
      cursor:entry?.after ?? new Fraction(0),end:a.clock.scoreEnd.sub(a.clock.start(last)),divisions:entry?.divisions ?? last.divisions,
    }, {
      previous:a.controls.filter(c=>c.measure.partId === last.partId && !c.alternate),
      opening:b.controls.filter(c=>c.measure.partId === opening.partId && !c.alternate && !c.pass),
      at:new Fraction(0), address:id=>id, channelResets,
    });
    references.restore();
    sources.set(last.partId,{measures:previous,clock:a.clock,boundChannel:undefined});
  }
  if (channelResets.size) bindWrittenChannels(a.root,sources,channelResets);
  const document = parseMusicXml(serializeMusicXml(a.document)), clock = measureTimeline(indexMusicXml(document));
  checkRoute(clock);
  return {xml:serializeMusicXml(document),partIds,ids};
}
