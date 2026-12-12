import { readMeterGroups } from './declaration-index.js';
import type { Element } from '@xmldom/xmldom';
import { staffRoleAfter, type IndexedScoreMeasure } from './index.js';
import type { ScoreStaffRole } from './staff-role-types.js';
import { InheritedPartDeclarations } from './inherited-part-declarations.js';
import { measureDeclarations, placeDeclaration, writeMeasureSetup } from './measure-declarations.js';
import { ensureInitialAttributes } from './rhythm-xml.js';
import { writeClef } from './set-clef.js';
import { mapStaffNumber, type ScoreStaffChange, type ScoreStaffStructureEdit } from './staff-structure-types.js';
import { ScoreError } from './types.js';
import { appendElement, child, childElements, directText, replaceText } from './xml.js';
import { uiMessage } from '../i18n/ui-message.js';

export function changeStaffDeclarations(measures: IndexedScoreMeasure[], edit: ScoreStaffStructureEdit, change: ScoreStaffChange) {
  const opening = measures[0]!, setup = measureDeclarations(measures, 0, true);
  const copies = new InheritedPartDeclarations();
  const newSettings: Element[] = [];
  const placeCopies: (() => void)[] = [];
  if (edit.type === 'add-staff') {
    let role: ScoreStaffRole | null = 'regular';
    for (const patch of opening.entries) {
      if (!patch.before.equals(0) || patch.node.localName !== 'attributes' || patch.node.namespaceURI !== opening.element.namespaceURI) continue;
      for (const details of childElements(patch.node,'staff-details')) if (Number(details.getAttribute('number') ?? 1) === edit.referenceStaff) {
        const copy = copies.copy(details);
        role = staffRoleAfter(details, role);
        if (role === 'ossia') for (const size of childElements(copy,'staff-size')) copy.removeChild(size);
        for (const field of childElements(copy,'staff-type')) copy.removeChild(field);
        copy.setAttribute('number',String(change.staff));
        newSettings.push(copy);
      }
    }
    for (const name of ['key','time','clef','transpose','for-part']) {
      const source = setup.values.get(name + ':' + edit.referenceStaff);
      if (!source) continue;
      const copy = copies.copy(source);
      copy.setAttribute('number', String(change.staff));
      newSettings.push(copy);
    }
    if (edit.clef) {
      let clef = newSettings.find(el => el.localName === 'clef');
      if (!clef) {
        clef = opening.element.ownerDocument!.createElement('clef');
        clef.setAttribute('number', String(change.staff));
        newSettings.push(clef);
      }
      writeClef(clef,edit.clef.clef,edit.clef.octaveChange);
    }
  }
  let meter1: Element | undefined, meter2: Element | undefined;
  let lastOpening: Element | undefined;
  const root = opening.element.ownerDocument!.documentElement!;
  const defaults = child(root,'defaults');
  const defaultLayouts = defaults ? childElements(defaults,'staff-layout') : [];
  for (const measure of measures) {
    const entries = measure.entries.filter(e => e.node.nodeType === 1 && e.node.namespaceURI === measure.element.namespaceURI);
    const patches = entries.filter(e => e.node.localName === 'attributes').sort((a,b) => a.before.compare(b.before));
    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i]!, attrs = patch.node as Element;
      const count = measure.contexts.findLast(c => c.at.compare(patch.before) <= 0)!.staffCount;
      if (measure === opening && patch.before.equals(0)) lastOpening = attrs;
      for (const field of childElements(attrs)) {
        if (field.namespaceURI !== attrs.namespaceURI) continue;
        const name = field.localName!;
        if (name === 'staves') {
          replaceText(field,String(Math.max(0,Number(directText(field)) + (change.type === 'add' ? 1 : -1))));
          continue;
        }
        if (name === 'part-symbol') {
          const top = Number(field.getAttribute('top-staff') ?? 1), bottom = Number(field.getAttribute('bottom-staff') ?? count);
          const full = top === 1 && bottom === count;
          const first = full ? 1 : mapStaffNumber(change,top) ?? top;
          const last = full ? count + (change.type === 'add' ? 1 : -1) : mapStaffNumber(change,bottom) ?? bottom-1;
          if (first > last) attrs.removeChild(field);
          else {
            if (first !== top || field.hasAttribute('top-staff')) field.setAttribute('top-staff',String(first));
            if (field.hasAttribute('bottom-staff') || !full && last !== (count + (change.type === 'add' ? 1 : -1))) field.setAttribute('bottom-staff',String(last));
          }
          continue;
        }
        const localDefault = name === 'clef' || name === 'staff-details';
        if (!localDefault && !['key','time','transpose','for-part','measure-style'].includes(name)) continue;
        const number = Number(field.getAttribute('number') ?? (localDefault ? 1 : 0));
        if (name === 'time' && change.staff === 1) {
          if (number === 0 || number === 1) meter1 = field;
          if (number === 0 || number === 2) meter2 = field;
          // Staff 1 carries the common clock. Preserve later changes on an empty new top staff.
          if (number === 1 && change.type === 'add' && !(measure === opening && patch.before.equals(0))) {
            const copy = copies.copy(field);
            copy.setAttribute('number','1');
            placeCopies.push(() => attrs.insertBefore(copy,field));
          }
        }
        if (!number) continue;
        const mapped = mapStaffNumber(change,number);
        if (mapped === undefined) attrs.removeChild(field);
        else if (mapped !== number) field.setAttribute('number',String(mapped));
      }
      if (change.type === 'delete' && change.staff === 1 && !patches[i+1]?.before.equals(patch.before)) {
        // Without a staff-2 declaration the deleted primary still owns every clock
        // transition, including a transition from a measured bar to senza-misura.
        if (!meter2 && meter1 && !meter1.parentNode) {
          meter1.setAttribute('number','1');
          placeDeclaration(attrs,meter1);
        } else if (meter2 && JSON.stringify(meter1 ? readMeterGroups(meter1) : null) !== JSON.stringify(readMeterGroups(meter2))) {
          throw new ScoreError('invalid-edit',uiMessage('Part {part}, measure {measure}, beat {beat}: the surviving first staff has a different time signature.',{part:change.partId,measure:measure.measureIndex+1,beat:patch.before.toFraction()}));
        }
      }
    }
    for (const print of childElements(measure.element,'print')) {
      for (const layout of childElements(print,'staff-layout')) {
        const staff = Number(layout.getAttribute('number') ?? 1), mapped = mapStaffNumber(change,staff);
        if (mapped === undefined) print.removeChild(layout);
        else if (mapped !== staff) layout.setAttribute('number',String(mapped));
      }
      for (const numbering of childElements(print,'measure-numbering')) {
        const at = entries.find(e => e.node === print)!.before;
        const count = measure.contexts.findLast(c => c.at.compare(at) <= 0)!.staffCount;
        const staff = Number(numbering.getAttribute('staff') ?? 1), mapped = mapStaffNumber(change,staff) ?? Math.min(staff,count-1);
        if (mapped !== staff) numbering.setAttribute('staff',String(mapped));
      }
    }
    for (const layout of defaultLayouts) {
      const staff = Number(layout.getAttribute('number') ?? 1), mapped = mapStaffNumber(change,staff);
      if (mapped === undefined || mapped === staff || staff > measure.contexts.at(-1)!.staffCount) continue;
      let print = child(measure.element,'print');
      if (!print) {
        print = appendElement(measure.element,'print');
        measure.element.insertBefore(print,measure.element.firstChild);
      }
      if (!childElements(print,'staff-layout').some(el => Number(el.getAttribute('number') ?? 1) === mapped)) {
        const copy = copies.copy(layout);
        copy.setAttribute('number',String(mapped));
        const later = childElements(print).find(el => el.namespaceURI === print.namespaceURI && ['measure-layout','measure-numbering','part-name-display','part-abbreviation-display'].includes(el.localName!));
        placeCopies.push(() => print.insertBefore(copy,later ?? null));
      }
    }
  }
  const initial = lastOpening ?? ensureInitialAttributes(opening.element);
  if (!setup.values.has('staves')) {
    const staves = opening.element.ownerDocument!.createElement('staves');
    staves.textContent = String(setup.staves + (change.type === 'add' ? 1 : -1));
    placeDeclaration(initial,staves);
  }
  copies.finish(root);
  for (const place of placeCopies) place();
  if (edit.type === 'add-staff') {
    const inheritedClef = newSettings.find(el => el.localName === 'clef');
    const otherSettings = newSettings.filter(el => el !== inheritedClef);
    if (otherSettings.length) {
      const attributes = opening.element.ownerDocument!.createElement('attributes');
      initial.parentNode!.insertBefore(attributes,initial.nextSibling);
      writeMeasureSetup(attributes,otherSettings);
    }
    // The engraver registers staff clefs in ascending order at the start of a part.
    const owner = ensureInitialAttributes(opening.element);
    const openingClefs = opening.entries.filter(e => e.before.equals(0) && e.node.localName === 'attributes' && e.node.namespaceURI === owner.namespaceURI)
      .flatMap(e => childElements(e.node,'clef'));
    if (inheritedClef) openingClefs.push(inheritedClef);
    const ordered = openingClefs.sort((a,b) => Number(a.getAttribute('number') ?? 1) - Number(b.getAttribute('number') ?? 1));
    let previous = 0;
    for (const clef of ordered) {
      const staff = Number(clef.getAttribute('number') ?? 1);
      for (let gap = previous + 1; gap < staff; gap++) {
        const defaultClef = owner.ownerDocument!.createElement('clef');
        writeClef(defaultClef,'treble',0);
        defaultClef.setAttribute('number',String(gap));
        placeDeclaration(owner,defaultClef);
      }
      clef.setAttribute('number',String(staff));
      placeDeclaration(owner,clef);
      previous = staff;
    }
  }
}
