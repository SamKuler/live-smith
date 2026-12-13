import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { bindInheritedSetup, placeDeclaration } from './measure-declarations.js';
import { ensureInitialAttributes } from './rhythm-xml.js';
import { writeClef } from './set-clef.js';
import { promotedStaffMeters } from './staff-meter-projection.js';
import { layoutDisplayStaff } from './layout-selection.js';
import type { ScoreLayoutPartSelection } from './types.js';
import { appendElement, child, childElements, replaceText } from './xml.js';

export function projectStaffDeclarations(measures:IndexedScoreMeasure[], rows:readonly number[]) {
  const display=new Map(rows.map((staff,i)=>[staff,i+1])), primary=rows[0]!;
  const promoted=primary===1 ? undefined : promotedStaffMeters(primary,'layout');
  const opening=measures[0]!, clefs:Element[]=[];
  for (const measure of measures) {
    const patches=measure.entries.filter(entry=>entry.node.namespaceURI===measure.element.namespaceURI &&
      entry.node.localName==='attributes').sort((a,b)=>a.before.compare(b.before));
    for (const [i,patch] of patches.entries()) {
      const attributes=patch.node as Element;
      const count=measure.contexts.findLast(c=>c.at.compare(patch.before)<=0)!.staffCount;
      for (const field of childElements(attributes)) {
        if (field.namespaceURI!==attributes.namespaceURI) continue;
        const name=field.localName!;
        if (name==='staves') {
          replaceText(field,String(rows.length));
        } else if (name==='part-symbol') {
          const top=Number(field.getAttribute('top-staff')??1), bottom=Number(field.getAttribute('bottom-staff')??count);
          const kept=rows.filter(staff=>staff>=top && staff<=bottom);
          if (!kept.length) attributes.removeChild(field);
          else {
            if (field.hasAttribute('top-staff')) field.setAttribute('top-staff',String(display.get(kept[0]!)!));
            if (field.hasAttribute('bottom-staff')) field.setAttribute('bottom-staff',String(display.get(kept.at(-1)!)!));
          }
        } else if (['clef','staff-details','time','key','transpose','for-part','measure-style'].includes(name)) {
          const n=Number(field.getAttribute('number')??(['clef','staff-details'].includes(name)?1:0));
          if (name==='time' && promoted?.retainClock(field,n)) continue;
          if (n) {
            const mapped=display.get(n);
            if (mapped===undefined) attributes.removeChild(field);
            else if (mapped!==n) field.setAttribute('number',String(mapped));
          }
          if (name==='clef' && field.parentNode && measure===opening && patch.before.equals(0)) clefs.push(field);
        }
      }
      if (!patches[i+1]?.before.equals(patch.before)) promoted?.finishBeat();
    }
    for (const print of childElements(measure.element,'print')) {
      for (const layout of childElements(print,'staff-layout')) {
        const n=Number(layout.getAttribute('number')??1), mapped=display.get(n);
        if (!mapped) print.removeChild(layout);
        else if (n!==mapped) layout.setAttribute('number',String(mapped));
      }
      for (const numbering of childElements(print,'measure-numbering')) {
        const n=Number(numbering.getAttribute('staff')??1), mapped=display.get(n)??1;
        if (n!==mapped) numbering.setAttribute('staff',String(mapped));
      }
    }
  }
  // The engraver allocates all staff slots from the opening. Later native staves start as empty rows.
  if (rows.length>1) {
    const initial=ensureInitialAttributes(opening.element);
    if (!child(initial,'staves')) {
      const count=appendElement(initial,'staves',String(rows.length));
      placeDeclaration(initial,count);
    }
  }
  // OSMD reads the opening clefs in staff order, including patches after a cursor rewind.
  if (clefs.length) {
    const owner=ensureInitialAttributes(opening.element);
    const number=(el:Element)=>Number(el.getAttribute('number')??1);
    let previous=0;
    for (const clef of clefs.sort((a,b)=>number(a)-number(b))) {
      const staff=number(clef);
      for (let gap=previous+1;gap<staff;gap++) {
        const fill=appendElement(owner,'clef');
        fill.setAttribute('number',String(gap));
        writeClef(fill,'treble',0);
        placeDeclaration(owner,fill);
      }
      placeDeclaration(owner,clef);
      previous=staff;
    }
  }
}

/** A shared numbered staff distance becomes part-local when the displayed row differs between parts. */
export function projectDefaultStaffLayouts(root:Element, partSelections:ScoreLayoutPartSelection[]) {
  const defaults=child(root,'defaults');
  if (!defaults) return;
  const parts=childElements(root,'part'), copies=new Map<Element,Element[]>();
  for (const field of childElements(defaults,'staff-layout')) {
    if (!field.hasAttribute('number')) continue;
    const n=Number(field.getAttribute('number')), targets=parts.map(part=>layoutDisplayStaff({partSelections},part.getAttribute('id')!,n));
    const mapped=targets[0];
    if (targets.every(t=>t===mapped)) {
      if (mapped===undefined) defaults.removeChild(field);
      else if (mapped!==n) field.setAttribute('number',String(mapped));
      continue;
    }
    defaults.removeChild(field);
    const placements:{print:Element;measure:Element;target:number}[]=[];
    for (const [i,part] of parts.entries()) {
      const target=targets[i];
      if (target===undefined) continue;
      for (const measure of childElements(part,'measure')) {
        const prints=childElements(measure,'print');
        if (prints.some(print=>childElements(print,'staff-layout').some(local=>Number(local.getAttribute('number')??1)===target))) continue;
        const print=prints[0]??appendElement(measure,'print');
        if (!prints.length) measure.insertBefore(print,measure.firstChild);
        placements.push({print,measure,target});
      }
    }
    for (const {print,measure,target} of placements) {
      // A sole destination retains the original element and every address into its subtree.
      const placed=placements.length===1 ? field : field.cloneNode(true) as Element;
      placed.setAttribute('number',String(target));
      const later=childElements(print).find(el=>['measure-layout','measure-numbering','part-name-display','part-abbreviation-display'].includes(el.localName!));
      print.insertBefore(placed,later??null);
      if (placed!==field) {
        const local=copies.get(measure)??[];
        local.push(placed);
        copies.set(measure,local);
      }
    }
  }
  for (const [measure,fields] of copies) bindInheritedSetup(fields,[measure],root);
}
