import { Validator } from '@cfworker/json-schema';
import type { Element } from '@xmldom/xmldom';
import { drumAppearanceProperties, type DrumAppearance } from './instrument-definition.js';
import { appendElement, child, childElements, replaceText } from './xml.js';

const fieldName = 'live-smith-drum-appearance-v1';
const validator = new Validator({type:'object',additionalProperties:false,properties:{id:{type:'string',minLength:1},...drumAppearanceProperties},
  required:['id',...Object.keys(drumAppearanceProperties)]});

function appearanceFields(part: Element) {
  const identification = child(part,'identification'), misc = identification && child(identification,'miscellaneous');
  return (misc ? childElements(misc,'miscellaneous-field') : []).flatMap(field => {
    if (field.getAttribute('name') !== fieldName) return [];
    try {
      const value: unknown = JSON.parse(field.textContent ?? '');
      if (validator.validate(value).valid) return [{field, value:value as DrumAppearance & {id:string}}];
    } catch { /* Keep unfamiliar field content intact during round trips. */ }
    return [];
  });
}

export function drumAppearances(part: Element): Map<string,DrumAppearance> {
  return new Map(appearanceFields(part).map(({value:{id,...appearance}}) => [id,appearance]));
}

export function appendDrumAppearance(part: Element, id: string, appearance: DrumAppearance) {
  let identification = child(part,'identification');
  if (!identification) {
    identification = appendElement(part,'identification');
    part.insertBefore(identification,part.firstChild);
  }
  const misc = child(identification,'miscellaneous') ?? appendElement(identification,'miscellaneous');
  const {displayStep,displayOctave,notehead} = appearance;
  appendElement(misc,'miscellaneous-field',JSON.stringify({id,displayStep,displayOctave,notehead})).setAttribute('name',fieldName);
}

export function projectDrumAppearances(part: Element, address: (id:string)=>string) {
  for (const {field,value} of appearanceFields(part)) replaceText(field,JSON.stringify({...value,id:address(value.id)}));
}
