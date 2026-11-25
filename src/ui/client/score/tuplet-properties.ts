import { NOTE_VALUES, type ScoreTupletEdit, type WrittenDuration } from '../../../score/types.js';
import { noteValueLabel } from './labels.js';

export interface TupletFields { actual: number; normal: number; unit: WrittenDuration }

export function createTupletProperties(initial: TupletFields, labels: { t(label: string): string; field(label: string,input: HTMLElement): HTMLLabelElement; button(label: string): HTMLButtonElement }, accept: (value: TupletFields) => void, cancel: () => void,
  existing?: { bracket:boolean|null; canReshape:boolean; choices:{id:string;label:string}[];selected:string; choose(id:string):void; edit(change:ScoreTupletEdit['change']):void }) {
  const element=document.createElement('form'); element.className='score-note-properties score-tuplet-properties';
  const count = (name:string, value:number, min:number) => {
    const input=document.createElement('input'); input.name=name; input.type='number'; input.min=String(min); input.max='32'; input.step='1'; input.required=true; input.value=String(value); return input;
  };
  const actual=count('tuplet-actual',initial.actual,2), normal=count('tuplet-normal',initial.normal,1);
  const value=document.createElement('select'); value.name='tuplet-unit';
  for (const unit of NOTE_VALUES) {
    const option=document.createElement('option'); option.value=unit; option.dataset.label=noteValueLabel(unit); option.textContent=labels.t(option.dataset.label); value.append(option);
  }
  value.value=initial.unit.value;
  const dots=count('tuplet-dots',initial.unit.dots,0); dots.max='3';
  const submit=labels.button(existing ? 'Apply tuplet ratio' : 'Create tuplet'), close=labels.button('Cancel'); submit.type='submit';
  if (existing && existing.choices.length>1) {
    const groups=document.createElement('select'); groups.name='tuplet-group';
    for(const choice of existing.choices) {
      const option=document.createElement('option');option.value=choice.id;option.textContent=choice.label;groups.append(option);
    }
    groups.value=existing.selected;groups.addEventListener('change',()=>existing.choose(groups.value));
    element.append(labels.field('Tuplet',groups));
  }
  if (!existing || existing.canReshape) element.append(labels.field('Actual notes',actual),labels.field('Normal notes',normal));
  if (!existing) element.append(labels.field('Unit',value),labels.field('Dots',dots));
  if (!existing || existing.canReshape) element.append(submit);
  if (existing) {
    const bracket=labels.button(existing.bracket===false ? 'Show tuplet bracket' : 'Hide tuplet bracket');
    bracket.addEventListener('click',()=>existing.edit({kind:'bracket',visible:existing.bracket===false}));
    element.append(bracket);
    if (existing.canReshape) {
      const dissolve=labels.button('Dissolve tuplet');
      dissolve.addEventListener('click',()=>existing.edit({kind:'dissolve'})); element.append(dissolve);
    }
  }
  element.append(close);
  element.addEventListener('submit',event=>{
    event.preventDefault();
    if (existing && !existing.canReshape) return;
    accept({ actual:actual.valueAsNumber,normal:normal.valueAsNumber,unit:{value:value.value as WrittenDuration['value'],dots:dots.valueAsNumber} });
  });
  close.addEventListener('click',cancel);
  return { element, focus:()=>element.querySelector<HTMLElement>('select,input,button')?.focus() };
}
