import { passagePartXml } from '../../../score/passage-part.js';
import { createScoreCanvas } from './canvas.js';
import type { PassagePreviewMode, ScorePassagePreview } from '../../../score/passage-preview.js';
import { isScorePassagePreview, isPassageNotationPreview } from '../wire-contracts/passage-preview.js';
import { createMidiPianoRoll, midiNoteName } from '../midi-piano-roll.js';
import { disambiguateScoreLabels } from './labels.js';

/** A local disclosure owns its pending read and releases it on collapse or retirement. */
export function createPassagePreview(input: { id: string; read(signal: AbortSignal, view:PassagePreviewMode): Promise<unknown> }) {
  const t = (text: string, values?: Record<string,string>) => window.LiveSmithI18n?.t(text,values)
    ?? Object.entries(values ?? {}).reduce((value,[key,replacement]) => value.replaceAll(`{${key}}`,replacement),text);
  const element = document.createElement('details'); element.className = 'score-passage-preview';
  const summary = document.createElement('summary'), body = document.createElement('div');
  const status = document.createElement('p'); status.className = 'field-hint'; status.setAttribute('role','status');
  const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'secondary';
  const content=document.createElement('div'); content.className='score-passage-content';
  const controls=document.createElement('div'); controls.className='score-passage-controls';
  function picker(name:string) {
    const label=document.createElement('label'), caption=document.createElement('span'), select=document.createElement('select');
    select.name=name; label.append(caption,select); controls.append(label);
    return {label,caption,select};
  }
  const partField=picker('passage-preview-part'), modeField=picker('passage-preview-mode');
  const addOption=(select:HTMLSelectElement,value:string,label:string)=>{const option=document.createElement('option'); option.value=value; option.textContent=label; select.append(option);};
  let mode:PassagePreviewMode='piano-roll', xml:string|undefined, canvas:ReturnType<typeof createScoreCanvas>|undefined;
  let drawing=0;
  const fullScoreOnly=new Set<string>();
  element.append(summary,body);
  let disposed = false, pending: AbortController | undefined, data: ScorePassagePreview | undefined;
  let failed = false, selectedPart = '';
  let roll: ReturnType<typeof createMidiPianoRoll> | undefined;
  const number = (value: number) => String(value);
  function render() {
    summary.textContent = t('Preview passage'); retry.textContent = t('Retry preview');
    if (!data) {
      status.textContent = t(failed ? 'Passage preview is unavailable. Try again.' : 'Loading passage preview…');
      retry.hidden = !failed; body.replaceChildren(status,retry); return;
    }
    const value = data, labels = disambiguateScoreLabels(value.parts.map(part => part.name || t('Untitled part')));
    const names = new Map(value.parts.map((part,index) => [part.id,labels[index]!]));
    const metadata = document.createElement('p'); metadata.className = 'field-hint';
    metadata.textContent = t('Length: {beats} quarter-note beats',{beats:number(value.durationBeats)});
    const events = value.events.filter(event => !selectedPart || event.partId === selectedPart);
    const lane = (event: typeof events[number]) => t('{part} · staff {staff} · voice {voice}',{part:names.get(event.partId)!,staff:String(event.staff),voice:event.voice});
    const voices = document.createElement('p'); voices.className = 'field-hint'; voices.textContent = [...new Set(events.map(lane))].join('; ');
    const describe = (event: typeof events[number]) => {
      const pitch = event.kind === 'rest' ? t('Rest') : event.kind === 'unpitched'
        ? [event.instrument || t('Unpitched note'),event.pitch === undefined ? t('MIDI key unavailable') : t('MIDI key {key}',{key:String(event.pitch)})].join(' · ')
        : Number.isInteger(event.pitch) && event.pitch! >= 0 && event.pitch! <= 127 ? `${midiNoteName(event.pitch!)} (${event.pitch})` : t('Sounding pitch {pitch}',{pitch:String(event.pitch)});
      return t('{source} · {pitch} · beat {beat} · length {length}',{source:lane(event),pitch,beat:number(event.startTime + 1),length:number(event.duration)});
    };
    const drawable = events.filter(event => event.pitch !== undefined && event.pitch >= 0 && event.pitch <= 127);
    const exceptional = events.filter(event => event.pitch === undefined || event.pitch < 0 || event.pitch > 127 || !Number.isInteger(event.pitch));
    if(controls.parentNode!==body) body.replaceChildren(controls,content);
    if(partField.select.options.length===0) {
      addOption(partField.select,'',t('All passage parts'));
      for(const part of value.parts) addOption(partField.select,part.id,names.get(part.id)!);
    }
    partField.select.options[0]!.textContent=t('All passage parts');
    for(const [i,part] of value.parts.entries()) partField.select.options[i+1]!.textContent=names.get(part.id)!;
    partField.caption.textContent=t('Passage part'); if(value.parts.length===1) partField.label.remove(); else if(!partField.label.parentNode) controls.prepend(partField.label);
    partField.select.value=selectedPart;
    modeField.caption.textContent=t('Passage view'); if(!value.notationAvailable) modeField.label.remove(); else if(!modeField.label.parentNode) controls.append(modeField.label);
    modeField.select.replaceChildren();
    addOption(modeField.select,'piano-roll',t('Piano roll')); addOption(modeField.select,'notation',t('Score notation')); modeField.select.value=mode;
    modeField.select.options[1]!.disabled=fullScoreOnly.has(selectedPart);
    if(mode==='notation') {
      if(content.contains(status)) status.textContent=t(content.contains(retry) ? 'Passage preview is unavailable. Try again.' : 'Loading passage preview…');
      return;
    }
    content.replaceChildren(metadata,voices);
    if(fullScoreOnly.has(selectedPart)) { const hint=document.createElement('p'); hint.textContent=t('Choose all passage parts to see these bar positions in notation.'); content.prepend(hint); }
    if (events.every(event => event.kind === 'rest')) { const rest = document.createElement('p'); rest.textContent = t('Rests only'); content.append(rest); }
    if (drawable.length) {
      roll ??= createMidiPianoRoll({id:input.id,label:() => t('Score passage piano roll')});
      roll.update({durationBeats:value.durationBeats,range:{start:0,end:value.durationBeats},
        notes:drawable.map(event => ({pitch:event.pitch!,startTime:event.startTime,duration:event.duration,description:describe(event)}))});
      content.append(roll.element);
    }
    if (exceptional.length) {
      const list = document.createElement('ul'); list.className = 'score-passage-events';
      for (const event of exceptional) { const item = document.createElement('li'); item.textContent = describe(event); list.append(item); }
      content.append(list);
    }
  }
  function stopDrawing() {
    ++drawing; canvas?.dispose(); canvas=undefined; content.style.minHeight='';
  }
  async function drawNotation() {
    const height=content.getBoundingClientRect().height;
    stopDrawing(); const ticket=drawing;
    pending?.abort(); const controller=new window.AbortController(); pending=controller;
    content.style.minHeight=height+'px'; status.textContent=t('Loading passage preview…'); content.replaceChildren(status);
    try {
      if (!xml) {
        const result=await input.read(controller.signal,'notation');
        if(ticket!==drawing || controller.signal.aborted || !element.open) return;
        if(!isPassageNotationPreview(result)) throw new Error('Invalid passage notation');
        xml=result.xml;
      }
      const partXml=selectedPart ? passagePartXml(xml,selectedPart) : xml;
      if(partXml===undefined) { fullScoreOnly.add(selectedPart); mode='piano-roll'; render(); return; }
      const view=createScoreCanvas(undefined,{preserveGaps:true}); canvas=view;
      content.replaceChildren(view.element);
      await view.update({xml:partXml,revision:0},[]);
    } catch {
      if(ticket!==drawing || controller.signal.aborted || !element.open) return;
      canvas?.dispose(); canvas=undefined; status.textContent=t('Passage preview is unavailable. Try again.');
      retry.hidden=false; content.replaceChildren(status,retry);
    } finally { if(ticket===drawing) content.style.minHeight=''; if(pending===controller) pending=undefined; }
  }
  modeField.select.addEventListener('change',()=>{
    mode=modeField.select.value as PassagePreviewMode;
    if(mode==='notation') void drawNotation(); else { pending?.abort(); stopDrawing(); render(); }
  });
  partField.select.addEventListener('change',()=>{
    selectedPart=partField.select.value;
    if(mode==='notation') void drawNotation(); else render();
  });
  function retire() { fullScoreOnly.clear(); stopDrawing(); xml=undefined; mode='piano-roll'; partField.select.replaceChildren(); pending?.abort(); pending = undefined; data = undefined; failed = false; roll = undefined; content.replaceChildren(); body.replaceChildren(); }
  async function read() {
    retire();
    if (disposed || !element.open) return;
    const controller = new window.AbortController(); pending = controller; render();
    try {
      const result = await input.read(controller.signal,'piano-roll');
      if (disposed || pending !== controller || !element.open) return;
      if (!isScorePassagePreview(result)) throw new Error('Invalid passage preview');
      data = result; selectedPart = ''; render();
    } catch {
      if (!disposed && pending === controller && element.open) { failed = true; render(); }
    } finally { if (pending === controller) pending = undefined; }
  }
  retry.addEventListener('click',() => { if(mode==='notation') void drawNotation(); else void read(); });
  element.addEventListener('toggle',() => { if (disposed) return; if (element.open) void read(); else retire(); });
  summary.textContent = t('Preview passage');
  return { element, refresh() { if (element.open) {render(); canvas?.refreshAccessibleNames();} else summary.textContent=t('Preview passage'); },
    dispose() { disposed = true; retire(); element.remove(); } };
}
