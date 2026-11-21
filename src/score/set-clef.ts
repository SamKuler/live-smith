import type { Element } from '@xmldom/xmldom';
import { SCORE_CLEF_NOTATION, type ScoreClef } from './clefs.js';
import { child, orderedChild, replaceText } from './xml.js';

const order = ['sign', 'line', 'clef-octave-change'];

export function writeClef(element: Element, clef: ScoreClef, octaveChange: number | undefined): void {
  const { sign, line } = SCORE_CLEF_NOTATION[clef];
  replaceText(orderedChild(element, 'sign', order), sign);
  replaceText(orderedChild(element, 'line', order), String(line));
  if (octaveChange === 0) {
    const shift = child(element, 'clef-octave-change');
    if (shift) {
      const hasPayload = shift.hasAttributes() || Array.from(shift.childNodes).some(node => node.nodeType !== 3 && node.nodeType !== 4);
      if (hasPayload) replaceText(shift,'0');
      else element.removeChild(shift);
    }
  } else if (octaveChange !== undefined) {
    replaceText(orderedChild(element, 'clef-octave-change', order), String(octaveChange));
  }
}
