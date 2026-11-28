import { isImeKeyboardEvent } from '../ime-keyboard.js';
import Fraction from 'fraction.js';
import { uiMessage } from '../../../i18n/ui-message.js';
import type { indexMusicXml } from '../../../score/index.js';
import { measureKey, measureTimeline } from '../../../score/measure-timeline.js';
import { createVoiceExchangePreview } from '../../../score/voice-exchange.js';
import { printedBeat } from '../../../score/position-label.js';
import { ScoreError, type ScoreVoiceExchange, type ScoreDocumentView } from '../../../score/types.js';
import { formatScoreMessage as localize, scorePartLabel } from './labels.js';
import { createScorePropertyFields, scoreMeasureChoices } from './property-fields.js';

/** A written selection proposes a rectangle; the form owns its explicit boundaries and staff list. */
export function createVoiceExchangeProperties(index:ReturnType<typeof indexMusicXml>, noteIds:readonly string[], continuous:boolean, onSubmit:()=>void,onCancel:()=>void, soundTieSources?: ScoreDocumentView['soundTieSources']) {
  const notes=noteIds.flatMap(id=>index.notes.get(id)??[]), clock=measureTimeline(index);
  if(!notes.length)throw new ScoreError('invalid-edit','Select notes or rests to define a passage.');
  const at=(note:typeof notes[number])=>clock.at(clock.measureMap.get(measureKey(note.view.partId,note.view.measureIndex))!,new Fraction(note.view.at));
  const first=notes.reduce((a,b)=>at(a).compare(at(b))<=0?a:b), last=notes.reduce((a,b)=>at(a).add(a.view.duration).compare(at(b).add(b.view.duration))>=0?a:b);
  const element=document.createElement('div');element.className='score-annotation-properties score-voice-exchange';
  const fields=createScorePropertyFields(element,'swap-voices');
  const voices=[...new Set(notes.map(n=>n.view.voice))];
  const voiceA=fields.input('first',voices[0]??'1','First voice'), voiceB=fields.input('second',voices.find(v=>v!==voiceA.value)??(voiceA.value==='2'?'1':'2'),'Second voice');
  function endpoint(side:'start'|'end',note:typeof first,stop:boolean) {
    const group=document.createElement('div');group.className='score-property-group';element.append(group);
    const part=fields.select(side+'-part',index.view.parts.map(p=>[p.id,localize(scorePartLabel(index.view.parts,p.id))]),note.view.partId,stop?'End part':'Start part',group,false);
    const bar=fields.select(side+'-measure',[],String(note.view.measureIndex),stop?'Last measure':'First measure',group,false);
    const populate=scoreMeasureChoices(bar,{base:0});populate(index.view.parts.find(p=>p.id===part.value),String(note.view.measureIndex));
    const measure=clock.measureMap.get(measureKey(note.view.partId,note.view.measureIndex))!;
    const offset=fields.input(side+'-offset',new Fraction(note.view.at).sub(measure.start).add(stop?note.view.duration:0).toFraction(),stop?'End offset (quarter notes)':'Start offset (quarter notes)','text',group);
    part.addEventListener('change',()=>{populate(index.view.parts.find(p=>p.id===part.value),'0');update();});
    return {part,bar,offset,populate,position:()=>{if(bar.value==='')throw new ScoreError('invalid-edit','Choose an existing measure and a beat within it.');return {partId:part.value,measureIndex:Number(bar.value),offset:offset.value.trim()};}};
  }
  const start=endpoint('start',first,false), end=endpoint('end',last,true);
  const staffGroup=document.createElement('div');staffGroup.className='score-property-group';element.append(staffGroup);
  const staffInputs=index.view.parts.flatMap(part=>{
    const count=Math.max(...index.measures.filter(m=>m.partId===part.id).flatMap(m=>m.contexts.map(c=>c.staffCount)));
    return Array.from({length:count},(_,i)=>{
      const staff=i+1, input=fields.input('staff-'+part.id+'-'+staff,'',localize(uiMessage('{part} · staff {staff}',{part:scorePartLabel(index.view.parts,part.id),staff})),'checkbox',staffGroup);
      input.checked=notes.some(n=>n.view.partId===part.id && n.view.staff===staff);
      return {input,partId:part.id,staff};
    });
  });
  const confirm=notes.length>1&&!continuous ? fields.input('continuous','','Use the continuous passage between these boundaries','checkbox') : undefined;
  const preview=document.createElement('output');preview.setAttribute('aria-live','polite');element.append(preview);
  const actions=document.createElement('div');actions.className='score-property-group';element.append(actions);
  const apply=fields.button('Swap voices',onSubmit,actions);fields.button('Cancel',onCancel,actions);
  let busy=false,blocked=false;
  const validation=createVoiceExchangePreview(index,soundTieSources);
  let inspected:{key:string;count:number}|{key:string;reason:unknown}|undefined;
  function command():ScoreVoiceExchange {
    return {type:'swap-voices',voices:[voiceA.value,voiceB.value],range:{start:start.position(),end:end.position(),staves:staffInputs.filter(s=>s.input.checked).map(({partId,staff})=>({partId,staff}))}};
  }
  function update() {
    for(const {input,partId,staff} of staffInputs) {
      const label=input.previousElementSibling as HTMLElement;
      delete label.dataset.label;label.textContent=localize(uiMessage('{part} · staff {staff}',{part:scorePartLabel(index.view.parts,partId),staff}));
    }
    start.populate(index.view.parts.find(p=>p.id===start.part.value));end.populate(index.view.parts.find(p=>p.id===end.part.value));
    const lines:string[]=[];
    try {
      const edit=command(), range=validation.range(edit.range);
      for(const staff of edit.range.staves) {
        const position=(at:Fraction,side:'start'|'end')=>{
          const located=range.clock.locate(staff.partId,at,side);
          return located.kind==='measure'?printedBeat(index,{...staff,measureIndex:located.measure.measureIndex,offset:located.offset.toFraction()}):uiMessage('Score quarter beat {beat}',{beat:at.add(1).toFraction()});
        };
        lines.push(localize(uiMessage('{part} · staff {staff} · voices {first} ↔ {second}',{part:scorePartLabel(index.view.parts,staff.partId),staff:staff.staff,first:edit.voices[0],second:edit.voices[1]})));
        lines.push(localize(uiMessage('Start {start} · End {end}',{start:position(range.start,'start'),end:position(range.end,'end')})));
      }
      const key=JSON.stringify(edit);
      if(inspected?.key!==key) {
        try {inspected={key,count:validation.inspect(edit).selection.length};}
        catch(reason){inspected={key,reason};}
      }
      if('reason'in inspected)throw inspected.reason;
      lines.push(localize(uiMessage('{count} written notes and rests in the passage.',{count:inspected.count})));
      lines.push(localize(uiMessage('The end position belongs to the following passage.')));
      if(confirm&&!confirm.checked)lines.push(localize(uiMessage('Confirm the continuous passage to include its intervening notes and rests.')));
      blocked=!!confirm&&!confirm.checked;
    } catch(reason) {
      lines.push(localize(reason instanceof ScoreError?reason.displayMessage:uiMessage('The score could not be updated. Try again.')));blocked=true;
    }
    preview.textContent=lines.join('\n');apply.disabled=busy||blocked;
  }
  for(const control of fields.controls)if(control.tagName!=='BUTTON')for(const event of ['input','change'])control.addEventListener(event,update);
  element.addEventListener('keydown',event=>{if(event.key==='Escape'&&!isImeKeyboardEvent(event)){event.preventDefault();event.stopPropagation();onCancel();}});
  update();
  return {element,command(){if(blocked)throw new ScoreError('invalid-edit',preview.textContent!);return command();},focus:()=>voiceA.focus(),dispose:()=>element.remove(),translate:update,
    setBusy(value:boolean){busy=value;for(const control of fields.controls)control.disabled=value;apply.disabled=value||blocked;}};
}
