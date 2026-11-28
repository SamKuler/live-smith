import { measureExcerptChoices, type MeasureExcerpt } from '../../../score/measure-excerpt.js';
import { notationExportFormats, type ScoreNotationFormat } from '../../../score/export-contracts.js';
import { uiMessage } from '../../../i18n/ui-message.js';
import { formatScoreMessage, scoreBarChoiceLabels, disambiguateScoreLabels } from '../score/labels.js';
import { positionScoreMenu } from '../score/action-menu.js';
import { createScorePropertyFields } from '../score/property-fields.js';

export interface ExcerptFormTarget {
  xml:string; writtenIds:readonly string[];
  onOpen?(): void;
  current(): boolean;
  save(format:ScoreNotationFormat,range:MeasureExcerpt):void;
}
export function excerptFileTitle(title:string,range:MeasureExcerpt) {
  return formatScoreMessage(uiMessage('{title} · Bars {first}–{last}',{title,first:range.first+1,last:range.last+1}));
}
export function openExcerptForm(anchor: HTMLButtonElement, target: ExcerptFormTarget, closed:()=>void) {
  const {bars, parts, range}=measureExcerptChoices(target.xml,target.writtenIds);
  const t=(s:string)=>window.LiveSmithI18n?.t(s)??s;
  const form=document.createElement('form'); form.className='floating-surface score-excerpt-form';
  form.setAttribute('role','dialog'); form.setAttribute('aria-label',t('Export measure range'));
  const heading=document.createElement('h3'); heading.textContent=t('Export measure range'); form.append(heading);
  const {select}=createScorePropertyFields(form,'excerpt');
  const labels=scoreBarChoiceLabels(bars.map((n,i)=>n||formatScoreMessage(uiMessage('Bar in score order {number}',{number:i+1}))),i=>i+1);
  const choices=labels.map((label,i)=>[String(i),label] as const);
  const first=select('first',choices,String(range.first),'First measure',form,false);
  const last=select('last',choices,String(range.last),'Last measure',form,false);
  const field=document.createElement('fieldset'),legend=document.createElement('legend'); legend.textContent=t('Parts'); field.append(legend); form.append(field);
  const partLabels=disambiguateScoreLabels(parts.map((p,i)=>p.name||formatScoreMessage(uiMessage('Part {number}',{number:i+1}))));
  const toggles=parts.map((p,i)=>{
    const label=document.createElement('label'), input=document.createElement('input');
    input.type='checkbox'; input.name='excerpt-part'; input.value=p.id; input.checked=range.partIds.includes(p.id);
    label.append(input,partLabels[i]!); field.append(label); return input;
  });
  const hint=document.createElement('p'); hint.className='field-hint'; hint.textContent=t('Includes all voices in the selected parts from the first measure through the last.'); form.append(hint);
  const format=select('format',notationExportFormats.map(f=>[f,f==='musicxml'?'MusicXML':f.toUpperCase()]),'musicxml','Format',form,false);
  const actions=document.createElement('div'); actions.className='score-form-actions'; form.append(actions);
  const submit=document.createElement('button'); submit.type='submit'; submit.className='primary'; submit.textContent=t('Export');
  const cancel=document.createElement('button'); cancel.type='button'; cancel.className='secondary'; cancel.textContent=t('Cancel'); actions.append(submit,cancel);
  const selected=()=>toggles.filter(input=>input.checked).map(input=>input.value);
  const validate=()=>{submit.disabled=first.selectedIndex<0||Number(first.value)>Number(last.value)||!selected().length;};
  validate(); form.addEventListener('change',validate);
  target.onOpen?.();
  anchor.parentElement!.append(form); first.focus();
  const outside=(e:PointerEvent)=>{if(e.target instanceof Node && !form.contains(e.target) && !anchor.contains(e.target)) close(false);};
  const stop=positionScoreMenu(anchor,form,()=>close(false));
  function close(focus=true) {
    stop(); document.removeEventListener('pointerdown',outside); form.remove(); closed(); if(focus&&anchor.isConnected)anchor.focus({preventScroll:true});
  }
  form.addEventListener('keydown',event=>{event.stopPropagation(); if(event.key==='Escape'){event.preventDefault();close();}});
  document.addEventListener('pointerdown',outside);
  cancel.addEventListener('click',()=>close());
  form.addEventListener('submit',event=>{
    event.preventDefault(); validate(); if(submit.disabled)return;
    const chosen={first:Number(first.value),last:Number(last.value),partIds:selected()};
    const available=target.current(); close();
    if(available) target.save(format.value as ScoreNotationFormat,chosen);
  });
  return {close,current:target.current};
}
