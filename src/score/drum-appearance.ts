import { Validator } from '@cfworker/json-schema';
import type { Element } from '@xmldom/xmldom';
import { drumAppearanceProperties, type DrumAppearance } from './instrument-definition.js';
import { appendPartMetadata, replaceText, scoreProjectFields } from './xml.js';

const fieldName = 'live-smith-drum-appearance-v1';
const validator = new Validator({type:'object',additionalProperties:false,properties:{id:{type:'string',minLength:1},...drumAppearanceProperties},
  required:['id',...Object.keys(drumAppearanceProperties)]});

function appearanceFields(part: Element) {
  return scoreProjectFields(part, [fieldName]).flatMap(field => {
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
  const {displayStep,displayOctave,notehead} = appearance;
  appendPartMetadata(part, fieldName, JSON.stringify({id,displayStep,displayOctave,notehead}));
}

export function projectDrumAppearances(part: Element, address: (id:string)=>string) {
  for (const {field,value} of appearanceFields(part)) replaceText(field,JSON.stringify({...value,id:address(value.id)}));
}
