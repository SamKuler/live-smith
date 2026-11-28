import Fraction from 'fraction.js';
import { createScoreIconButton, removeScoreRowIcon } from './icon-button.js';
import { createScorePropertyFields } from './property-fields.js';
import type { ReviewCommentEdit, ReviewCommentView, ReviewMarker, ReviewPosition, ReviewTarget, ScorePart } from '../../../score/types.js';

export function createReviewCommentPanel(options:{
  comments():readonly ReviewCommentView[]; parts():readonly ScorePart[]; scope():string; writable():boolean;
  readOnly?():boolean; notePosition?(id:string):ReviewPosition|undefined;
  target?():ReviewTarget[]; submit?(edit:ReviewCommentEdit):Promise<string|undefined>;
  reveal(comment:ReviewCommentView):void; close():void;
}) {
  const t=(s:string)=>window.LiveSmithI18n?.t(s)??s;
  const element=document.createElement('section');
  element.className='score-note-properties score-review-comments';
  element.hidden=true;
  const fields=createScorePropertyFields(element,'review');
  const header=document.createElement('header');
  header.className='score-review-header';
  const heading=document.createElement('h3');
  const navigation=document.createElement('div');
  navigation.className='score-review-navigation';
  const list=document.createElement('select');
  list.name='review-comment';
  function icon(caption:string,path:string,action:()=>void) {
    const control=createScoreIconButton(t(caption),path);
    control.dataset.iconLabel=caption;
    control.addEventListener('click',action);
    return control;
  }
  const previous=icon('Previous comment','m15 18-6-6 6-6',()=>step(-1));
  const next=icon('Next comment','m9 6 6 6-6 6',()=>step(1));
  const close=icon('Close','M6 6l12 12M18 6 6 18',()=>options.close());
  navigation.append(previous,list,next);
  header.append(heading,navigation,close);

  const text=document.createElement('textarea');
  text.name='review-text';
  text.rows=2;
  const editorField=fields.label('Comment',text);
  editorField.className='score-review-editor';
  const reading=document.createElement('p');
  reading.className='score-review-reading';
  const location=document.createElement('p');
  location.className='field-hint score-review-location';
  location.setAttribute('role','status');

  const positions=document.createElement('div');
  positions.className='score-review-position';
  const part=fields.select('part',[],'','Part',positions);
  const staff=fields.input('staff','1','Staff','number',positions);
  const measure=fields.input('measure','1','Measure','number',positions);
  const beat=fields.input('beat','1','Beat','text',positions);
  staff.min=measure.min='1';

  const actions=document.createElement('div');
  actions.className='score-review-actions';
  const show=fields.button('Show location',()=>{const c=current();if(c)options.reveal(c);});
  const attach=fields.button('Use current selection',()=>{scope=options.scope();target=options.target?.()??[];selecting=true;refresh();});
  const pick=fields.button('Pick on score',()=>{scope=options.scope();target=[];selecting=true;refresh();});
  const remove=icon('Delete comment',removeScoreRowIcon,()=>{void submit(true);});
  const save=fields.button('Save comment',()=>{void submit(false);});
  save.className='primary';
  actions.append(show,attach,pick,remove,save);
  element.append(header,editorField,reading,location,positions,actions);
  let id:string|undefined,scope='',target:ReviewTarget[]|undefined,selecting=false,submitting=false;
  let savedText='';
  function current(){return options.comments().find(c=>c.id===id);}
  function loadComment(comment:ReviewCommentView|undefined) {
    id=comment?.id;scope=options.scope();target=undefined;selecting=false;
    text.value=comment?.text??'';savedText=text.value;
  }
  function choose(chosen:string|undefined,reveal=false) {
    const c=options.comments().find(comment=>comment.id===chosen);
    loadComment(c);
    refresh();if(reveal&&c)options.reveal(c);
  }
  list.addEventListener('change',()=>choose(list.value,true));
  const step=(offset:number)=>{const all=options.comments();if(all.length)choose(all[(all.findIndex(c=>c.id===id)+offset+all.length)%all.length]!.id,true);};
  function describe(p:ReviewPosition & {partName?:string}){const name=p.partName??options.parts().find(part=>part.id===p.partId)?.name;
    return [name,t('Staff')+' '+p.staff,t('Measure')+' '+(p.measureIndex+1),t('Beat')+' '+new Fraction(p.offset).add(1).toFraction()].filter(Boolean).join(' · ');}
  function targetLabel(targets:ReviewTarget[]) {
    const item=targets[0]!;
    const point=item.kind==='note'?options.notePosition?.(item.noteId):item.kind==='point'?item.position:item.start;
    const start=point?describe(point):t('Selected score target');
    if(item.kind==='range' && targets.length===1)return start+' – '+t('Measure')+' '+(item.end.measureIndex+1)+' · '+t('Beat')+' '+new Fraction(item.end.offset).add(1).toFraction();
    return targets.length===1?start:start+' · '+t('Selected locations')+' × '+targets.length;
  }
  let language:string|undefined;
  function refresh(){
    if(element.hidden)return;
    if(language!==document.documentElement.lang){
      language=document.documentElement.lang;
      for(const label of element.querySelectorAll<HTMLElement>('[data-label]'))label.textContent=t(label.dataset.label!);
      for(const control of [previous,next,close,remove]){
        const name=t(control.dataset.iconLabel!);control.setAttribute('aria-label',name);control.dataset.tooltip=name;
      }
    }
    const all=options.comments(),canEdit=!!options.submit&&!options.readOnly?.();
    const pendingEdits=selecting || text.value!==savedText;
    let c=all.find(comment=>comment.id===id);
    if(!pendingEdits && !submitting) {
      c??=all[0];
      if(c?.id!==id || scope!==options.scope())loadComment(c);
    }
    const missingDraft=!!id && !c && pendingEdits;
    const creating=canEdit && !id && selecting, editing=canEdit && (!!c||creating);
    const writable=editing&&options.writable()&&!submitting, stale=scope!==options.scope();
    heading.textContent=t(creating?'Add review comment':'Review comments');
    list.setAttribute('aria-label',t('Review comments'));
    const ids=all.map(c=>[c.id,c.text]);
    if(list.dataset.contents!==JSON.stringify(ids)) {
      list.dataset.contents=JSON.stringify(ids); list.replaceChildren(...ids.map(([id,text])=>{const o=document.createElement('option');o.value=id!;o.textContent=text!;return o;}));
    }
    list.value=id??'';
    navigation.hidden=creating||!all.length;
    previous.hidden=next.hidden=all.length<2;
    editorField.hidden=!editing && !(canEdit&&missingDraft);
    reading.hidden=!c||canEdit;
    if(!reading.hidden)reading.textContent=c!.text;
    show.hidden=!c||c.detached===c.segments||(editing&&selecting);
    show.disabled=show.hidden;
    text.readOnly=!writable;
    attach.hidden=!editing||!stale&&(!c||selecting);
    attach.disabled=!writable;
    remove.hidden=!c||!canEdit;
    remove.disabled=!writable||stale;
    save.hidden=!editing;
    save.disabled=!writable||stale||!text.value.trim()||Array.from(text.value).length>2048;
    pick.hidden=!editing||!selecting||!target?.length||stale;
    pick.disabled=!writable;
    positions.hidden=!editing||!selecting||!!target?.length||stale;
    if(!positions.hidden){
      const parts=options.parts(),signature=JSON.stringify(parts.map(p=>[p.id,p.name]));
      if(part.dataset.parts!==signature){
        part.dataset.parts=signature;part.replaceChildren(...parts.map(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.name;return o;}));
      }
    }
    actions.hidden=[show,attach,pick,remove,save].every(control=>control.hidden);
    const summary=missingDraft?t('Restore this comment to continue editing.'):editing&&stale?t('The score changed. Select the target again.'):editing&&selecting?(target?.length?targetLabel(target):t('Choose a beat on the score or enter its position.')):
      c?[c.detached?t('Needs reattachment'):'',c.markers[0]?describe(c.markers[0].position):describe(c.last),
        !c.markers.length&&c.detached<c.segments?t('View in full score or source'):''].filter(Boolean).join(' · '):t('No review comments');
    if(location.textContent!==summary)location.textContent=summary;
  }
  text.addEventListener('input',refresh);
  async function submit(deleting:boolean) {
    if(!options.submit||!options.writable()||submitting||scope!==options.scope())return;
    let targets=target,errorText:string|undefined;
    try {
      if(!deleting&&selecting&&!targets?.length) {
        const offset=new Fraction(beat.value).sub(1);
        if(!part.value||Number(staff.value)<1||Number(measure.value)<1||offset.compare(0)<0)throw Error(t('Choose a valid score position.'));
        targets=[{kind:'point',position:{partId:part.value,staff:Number(staff.value),measureIndex:Number(measure.value)-1,offset:offset.toFraction()}}];
      }
      const edit:ReviewCommentEdit=deleting&&id?{type:'delete-review-comment',commentId:id}:id?{type:'update-review-comment',commentId:id,text:text.value,...(targets?{target:targets}:{})}
        :{type:'add-review-comment',text:text.value,target:targets??[]};
      submitting=true;refresh();
      const created=await options.submit(edit);
      if(!element.hidden)choose(deleting?options.comments()[0]?.id:created??id);
    } catch(error){errorText=error instanceof Error?error.message:String(error);}
    finally{submitting=false;refresh();if(errorText)location.textContent=errorText;}
  }
  element.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopPropagation();options.close();}});
  return {element,refresh,open(chosen?:string,takeFocus=true){element.hidden=false;choose(chosen??options.comments()[0]?.id);if(takeFocus)(navigation.hidden?close:list).focus();},
    add(){element.hidden=false;loadComment(undefined);selecting=true;target=options.target?.()??[];refresh();text.focus();},
    pick(value:ReviewTarget){if(element.hidden||!selecting||target?.length||!options.writable())return false;target=[value];scope=options.scope();refresh();text.focus();return true;},
    picking(){return !element.hidden&&selecting&&!target?.length&&options.writable();},close(){element.hidden=true;selecting=false;}};
}

export function reviewPosition(marker:ReviewMarker){return {...marker.position,voice:'1'};}
