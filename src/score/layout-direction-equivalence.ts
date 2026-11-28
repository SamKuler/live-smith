import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { annotationText, readTempo } from './annotation-index.js';
import { navigationSoundAttributes } from './part-navigation.js';
import { readNavigation } from './symbol-read.js';
import { decimalText, metronomeRates } from './rhythm-time.js';
import { child, childElements } from './xml.js';

function numeric(value: string): string {
  const text = value.trim();
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? new Fraction(text).toFraction() : text;
}

function audibleKey(played: Fraction, position: number | undefined, value: unknown, passes: string | null): string {
  const visits = passes === null ? null : [...new Set(passes.split(',').map(value => value.trim()))].sort();
  return JSON.stringify(['playback', played.toFraction(), position, value, visits]);
}

/** Unrecognized direction symbols retain their XML semantics; application IDs only identify instances. */
function symbolContent(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) node.removeAttribute('id');
  return copy.toString();
}

export function navigationFacts(element:Element, played:Fraction, phase:number) {
  const sound = element.localName === 'sound' ? element : child(element,'sound');
  return navigationSoundAttributes.flatMap(attribute => {
    const value = sound?.getAttribute(attribute);
    if (!sound || value == null) return [];
    const label = attribute === 'fine' ? 'fine' : value.trim().replace(/\s+/gu,' ');
    return [{attribute,key:audibleKey(played,phase,[attribute,label],sound.getAttribute('time-only'))}];
  });
}

function directionFacts(element: Element, written: Fraction, played: Fraction, phase: number, interval: number | undefined) {
  const sound = element.localName === 'sound' ? element : child(element, 'sound');
  const rate = sound?.getAttribute('tempo');
  const soundKey = rate ? audibleKey(played, interval, numeric(rate), sound!.getAttribute('time-only')) : undefined;
  const jumps=navigationFacts(element,played,phase);
  const marks = childElements(element, 'direction-type').flatMap(type => childElements(type).map(node => {
    const name = node.localName;
    let value: unknown;
    let prints = true;
    let implicit: string | undefined, implicitRate: Fraction | undefined;
    const navigation = node.namespaceURI === element.namespaceURI && readNavigation(node,element);
    if (navigation) value = navigation.symbol === 'fine' ? {symbol:'fine'} : navigation;
    else if (node.namespaceURI === element.namespaceURI && (name === 'rehearsal' || name === 'words')) {
      value = annotationText(node);
    } else if (node.namespaceURI === element.namespaceURI && name === 'metronome') {
      prints = node.getAttribute('print-object') !== 'no';
      const tempo = readTempo(node);
      if (tempo) {
        const rates = metronomeRates(tempo.beat, tempo.perMinute);
        value = [tempo.beat, rates.written.toFraction()];
        implicitRate = rates.quartersPerMinute;
        implicit = audibleKey(played, interval, implicitRate.toFraction(), null);
      } else {
        value = symbolContent(node);
        implicit = JSON.stringify(['metronome',played.toFraction(),interval,value]);
      }
    } else value = symbolContent(node);
    const printKey = prints ? JSON.stringify(['print',written.toFraction(),node.namespaceURI,name,value]) : undefined;
    return {node, printKey, implicit, implicitRate};
  }));
  return {marks, sound, soundKey, jumps};
}

export function layoutDirectionInventory() {
  const known = new Set<string>();
  function remember(facts: ReturnType<typeof directionFacts>) {
    for (const mark of facts.marks) {
      if (mark.printKey) known.add(mark.printKey);
      if (!facts.soundKey && mark.implicit) known.add(mark.implicit);
    }
    if (facts.soundKey) known.add(facts.soundKey);
    for (const jump of facts.jumps) known.add(jump.key);
  }
  return {
    include(element: Element, written: Fraction, played: Fraction, phase: number, interval: number | undefined) {
      remember(directionFacts(element,written,played,phase,interval));
    },
    missing(copy: Element, written: Fraction, played: Fraction, phase: number, interval: number | undefined): Element[] {
      const facts = directionFacts(copy,written,played,phase,interval);
      const controls = new Map<string,Element>();
      const retained = facts.marks.filter(mark => {
        // Empty words keep their XML address without adding a visible marking.
        // A hidden metronome contributes its effective tempo without occupying a printed slot.
        const key = mark.printKey ?? facts.soundKey ?? mark.implicit;
        if (!key || !known.has(key) || mark.node.localName === 'words' && !mark.node.namespaceURI && !annotationText(mark.node).trim()) return true;
        if (!facts.soundKey && mark.implicit && !known.has(mark.implicit)) {
          if (!mark.implicitRate) return true;
          const sound = copy.ownerDocument!.createElementNS(copy.namespaceURI,'sound');
          sound.setAttribute('tempo',decimalText(mark.implicitRate));
          controls.set(mark.implicit,sound);
        }
        const type = mark.node.parentNode!;
        type.removeChild(mark.node);
        if (!childElements(type).length) copy.removeChild(type);
        return false;
      });
      const duplicateSound = facts.soundKey && known.has(facts.soundKey);
      // Keep a sounding override if removing it would give a retained metronome a different rate or repeat pass.
      const needsOverride = retained.some(mark => mark.implicit && mark.implicit !== facts.soundKey);
      if (duplicateSound && !needsOverride) facts.sound!.removeAttribute('tempo');
      for (const jump of facts.jumps) if (known.has(jump.key)) facts.sound!.removeAttribute(jump.attribute);
      const keepSound = facts.sound && (facts.sound.hasAttribute('tempo') || navigationSoundAttributes.some(name=>facts.sound!.hasAttribute(name)));
      const result = [...controls.values()];
      if (retained.length) {
        if (facts.sound && !keepSound) copy.removeChild(facts.sound);
        result.push(copy);
      } else if (facts.sound && keepSound) result.push(facts.sound);
      return result;
    },
  };
}
