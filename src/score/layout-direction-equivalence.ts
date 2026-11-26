import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { annotationText, readTempo } from './annotation-index.js';
import { readNavigation } from './symbol-read.js';
import { decimalText, durationBeats } from './rhythm-time.js';
import { child, childElements } from './xml.js';

function numeric(value: string): string {
  const text = value.trim();
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? new Fraction(text).toFraction() : text;
}

function audibleKey(played: Fraction, bpm: string, passes: string | null): string {
  const visits = passes === null ? null : [...new Set(passes.split(',').map(value => value.trim()))].sort();
  return JSON.stringify(['playback', played.toFraction(), bpm, visits]);
}

/** Unrecognized direction symbols retain their XML semantics; application IDs only identify instances. */
function symbolContent(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) node.removeAttribute('id');
  return copy.toString();
}

function directionFacts(element: Element, written: Fraction, played: Fraction) {
  const sound = element.localName === 'sound' ? element : child(element, 'sound');
  const rate = sound?.getAttribute('tempo');
  const soundKey = rate ? audibleKey(played, numeric(rate), sound!.getAttribute('time-only')) : undefined;
  const marks = childElements(element, 'direction-type').flatMap(type => childElements(type).map(node => {
    const name = node.localName;
    let value: unknown;
    let implicit: string | undefined, implicitRate: Fraction | undefined;
    if (node.namespaceURI === element.namespaceURI && (name === 'rehearsal' || name === 'words')) {
      value = readNavigation(node,element) ?? annotationText(node);
    } else if (node.namespaceURI === element.namespaceURI && name === 'metronome') {
      const tempo = readTempo(node);
      if (tempo) {
        const rate = new Fraction(tempo.perMinute.trim());
        value = [tempo.beat, rate.toFraction()];
        implicitRate = rate.mul(durationBeats(tempo.beat));
        implicit = audibleKey(played, implicitRate.toFraction(), null);
      } else {
        value = symbolContent(node);
        implicit = JSON.stringify(['metronome',played.toFraction(),value]);
      }
    } else value = symbolContent(node);
    const key = JSON.stringify(['print',written.toFraction(),node.namespaceURI,name,value]);
    return {node, key, implicit, implicitRate};
  }));
  return {marks, sound, soundKey};
}

export function layoutDirectionInventory() {
  const known = new Set<string>();
  function remember(facts: ReturnType<typeof directionFacts>) {
    for (const mark of facts.marks) {
      known.add(mark.key);
      if (!facts.soundKey && mark.implicit) known.add(mark.implicit);
    }
    if (facts.soundKey) known.add(facts.soundKey);
  }
  return {
    include(element: Element, written: Fraction, played: Fraction) {
      remember(directionFacts(element,written,played));
    },
    missing(copy: Element, written: Fraction, played: Fraction): Element[] {
      const facts = directionFacts(copy,written,played);
      const controls = new Map<string,Element>();
      const retained = facts.marks.filter(mark => {
        if (!known.has(mark.key)) return true;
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
      const keepSound = facts.sound && (!duplicateSound || needsOverride);
      const result = [...controls.values()];
      if (retained.length) {
        if (facts.sound && !keepSound) copy.removeChild(facts.sound);
        result.push(copy);
      } else if (facts.sound && keepSound) result.push(facts.sound);
      return result;
    },
  };
}
