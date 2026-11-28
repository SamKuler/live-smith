import type { ScorePassagePreview } from '../../../score/passage-preview.js';
import { isScorePassagePreview } from '../wire-contracts/passage-preview.js';
import { createMidiPianoRoll, midiNoteName } from '../midi-piano-roll.js';
import { disambiguateScoreLabels } from './labels.js';

/** A local disclosure owns its pending read and releases it on collapse or retirement. */
export function createPassagePreview(input: { id: string; read(signal: AbortSignal): Promise<unknown> }) {
  const t = (text: string, values?: Record<string,string>) => window.LiveSmithI18n?.t(text,values)
    ?? Object.entries(values ?? {}).reduce((value,[key,replacement]) => value.replaceAll(`{${key}}`,replacement),text);
  const element = document.createElement('details'); element.className = 'score-passage-preview';
  const summary = document.createElement('summary'), body = document.createElement('div');
  const status = document.createElement('p'); status.className = 'field-hint'; status.setAttribute('role','status');
  const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'secondary';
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
    body.replaceChildren(metadata,voices);
    if (value.parts.length > 1) {
      const label = document.createElement('label'), caption = document.createElement('span'), select = document.createElement('select');
      caption.textContent = t('Passage part'); select.name = 'passage-preview-part';
      for (const part of [{id:'',name:t('All passage parts')},...value.parts.map(part => ({id:part.id,name:names.get(part.id)!}))]) {
        const option = document.createElement('option'); option.value = part.id; option.textContent = part.name; select.append(option);
      }
      select.value = selectedPart; select.addEventListener('change',() => { selectedPart = select.value; render(); body.querySelector<HTMLSelectElement>('select')?.focus({preventScroll:true}); });
      label.append(caption,select); body.append(label);
    }
    if (events.every(event => event.kind === 'rest')) { const rest = document.createElement('p'); rest.textContent = t('Rests only'); body.append(rest); }
    if (drawable.length) {
      roll ??= createMidiPianoRoll({id:input.id,label:() => t('Score passage piano roll')});
      roll.update({durationBeats:value.durationBeats,range:{start:0,end:value.durationBeats},
        notes:drawable.map(event => ({pitch:event.pitch!,startTime:event.startTime,duration:event.duration,description:describe(event)}))});
      body.append(roll.element);
    }
    if (exceptional.length) {
      const list = document.createElement('ul'); list.className = 'score-passage-events';
      for (const event of exceptional) { const item = document.createElement('li'); item.textContent = describe(event); list.append(item); }
      body.append(list);
    }
  }
  function retire() { pending?.abort(); pending = undefined; data = undefined; failed = false; roll = undefined; body.replaceChildren(); }
  async function read() {
    retire();
    if (disposed || !element.open) return;
    const controller = new window.AbortController(); pending = controller; render();
    try {
      const result = await input.read(controller.signal);
      if (disposed || pending !== controller || !element.open) return;
      if (!isScorePassagePreview(result)) throw new Error('Invalid passage preview');
      data = result; selectedPart = ''; render();
    } catch {
      if (!disposed && pending === controller && element.open) { failed = true; render(); }
    } finally { if (pending === controller) pending = undefined; }
  }
  retry.addEventListener('click',() => void read());
  element.addEventListener('toggle',() => { if (disposed) return; if (element.open) void read(); else retire(); });
  summary.textContent = t('Preview passage');
  return { element, refresh() { if (element.open) render(); else summary.textContent=t('Preview passage'); },
    dispose() { disposed = true; retire(); element.remove(); } };
}
