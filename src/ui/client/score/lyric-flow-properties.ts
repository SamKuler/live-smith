import { formatUiMessage } from '../../../i18n/ui-message.js';
import type { indexMusicXml } from '../../../score/index.js';
import { lyricAttacks } from '../../../score/lyric-attacks.js';
import { lyricLocation, planLyricFlow } from '../../../score/lyric-flow.js';
import { ScoreError, type LyricFlowEdit, type ScorePosition } from '../../../score/types.js';
import { removeScoreRowIcon } from './icon-button.js';
import { formatScoreMessage, scorePartLabel } from './labels.js';

export interface LyricDraft { mode: 'voice' | 'selection'; verses: LyricFlowEdit['verses'] }
export function lyricFlowProperties(options: {
  index: ReturnType<typeof indexMusicXml>; position: ScorePosition; noteIds: string[]; verse: string;
  iconButton(label: string, path: string): HTMLButtonElement;
  draft?: LyricDraft; onSubmit(): void; onCancel(): void; onReload(draft: LyricDraft): void;
}) {
  const t = (source: string, values: Record<string,string> = {}) => window.LiveSmithI18n?.t(source,values) ?? formatUiMessage({source,values});
  const element = document.createElement('div'); element.className = 'score-annotation-properties score-lyric-flow';
  const body = document.createElement('div'); body.className = 'score-lyric-fields';
  const fields = document.createElement('fieldset'); body.append(fields); element.append(body);
  const texts: { verse: HTMLInputElement; text: HTMLTextAreaElement; remove: HTMLButtonElement }[] = [];
  const caption = (node: HTMLElement, key: string) => { node.dataset.label = key; node.textContent = t(key); };
  function button(key: string, action: () => void, parent: HTMLElement) {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; caption(node,key);
    node.addEventListener('click',action); parent.append(node); return node;
  }
  function label(key: string, input: HTMLElement, parent: HTMLElement) {
    const wrapper = document.createElement('label'), title = document.createElement('span'); caption(title,key); wrapper.append(title,input); parent.append(wrapper); return wrapper;
  }
  let defaultSelection = false;
  if (options.noteIds.length > 1) {
    try { defaultSelection = lyricAttacks(options.index,{kind:'selection',noteIds:options.noteIds}).eligible.length > 1; }
    catch { defaultSelection = true; }
  }
  const range = document.createElement('select'); range.name = 'lyric-range';
  for (const [mode,key] of [['voice','From current position'],['selection','Selected notes']] as const) {
    const option = document.createElement('option'); option.value = mode; caption(option,key); option.disabled = mode === 'selection' && !options.noteIds.length; range.append(option);
  }
  range.value = options.draft?.mode ?? (defaultSelection ? 'selection' : 'voice');
  const address = document.createElement('output'), locations = document.createElement('div'); locations.className = 'score-property-group';
  fields.append(locations); label('Range',range,locations); locations.append(address);
  const rows = document.createElement('div'); rows.className = 'score-lyric-rows'; fields.append(rows);
  function addRow(verse: string, initial: string) {
    const group = document.createElement('div'); group.className = 'score-property-group'; rows.append(group);
    const number = document.createElement('input'); number.name = 'lyric-verse'; number.value = verse; label('Verse',number,group);
    const text = document.createElement('textarea'); text.name = 'lyric-text'; text.rows = 2; text.value = initial; text.placeholder = 'Ma-ry sang _ _'; label('Lyrics',text,group);
    const remove = options.iconButton('Remove verse', removeScoreRowIcon);
    remove.addEventListener('click', () => {
      const index = texts.findIndex(row => row.text === text);
      texts.splice(index, 1); group.remove(); changed();
      texts[Math.min(index, texts.length - 1)]?.text.focus();
    });
    group.append(remove);
    texts.push({verse:number,text,remove});
  }
  for (const row of options.draft?.verses ?? [{verse:options.verse,text:''}]) addRow(row.verse,row.text);
  button('Add verse',() => { let v=1; while (texts.some(row => row.verse.value === String(v))) v++; addRow(String(v),''); changed(); texts.at(-1)!.text.focus(); },fields);
  const output = document.createElement('div'); output.className='score-lyric-preview'; output.setAttribute('aria-live','polite'); fields.append(output);
  const replace = document.createElement('input'); replace.type='checkbox'; replace.name='replace-lyrics';
  const confirmation = label('Replace conflicting lyrics',replace,fields);
  const actions = document.createElement('div'); actions.className='score-property-group'; element.append(actions);
  const apply = button('Apply',options.onSubmit,actions); apply.dataset.scoreAction='apply-annotation';
  const cancel = button('Cancel',options.onCancel,actions); cancel.dataset.scoreAction='cancel-annotation';
  const reload = button('Reload annotation fields',() => options.onReload(draft()),actions);
  const stale = document.createElement('output'); caption(stale,'The score changed. Reload these fields before applying.'); actions.prepend(stale);
  let blocked = false, invalidated = false, generation = 0, command: LyricFlowEdit | undefined, conflicts = false;
  function draft(): LyricDraft { return { mode:range.value as LyricDraft['mode'], verses:texts.map(row => ({verse:row.verse.value,text:row.text.value})) }; }
  function controls() {
    fields.disabled = blocked || invalidated; apply.disabled = fields.disabled || !command || conflicts && !replace.checked;
    stale.hidden = reload.hidden = !invalidated; reload.disabled = blocked;
    for (const row of texts) row.remove.disabled = texts.length < 2;
  }
  function refresh() {
    output.replaceChildren(); command = undefined; conflicts = false;
    const input = draft(), target = input.mode === 'voice' ? {kind:'voice',position:options.position} as const : {kind:'selection',noteIds:options.noteIds} as const;
    address.textContent = '';
    const line = (message: string) => { const p = document.createElement('p'); p.textContent=message; output.append(p); };
    try {
      const candidate: LyricFlowEdit = {type:'flow-lyrics',target,verses:input.verses};
      const range = lyricAttacks(options.index,target), first = range.eligible[0]?.carrier;
      const location = (note: NonNullable<typeof first>) => formatScoreMessage(lyricLocation(note,options.index));
      if (first) {
        const owner = first.view;
        address.textContent = [scorePartLabel(options.index.view.parts, owner.partId), t('Staff')+' '+owner.staff, t('Voice')+' '+owner.voice, location(first)].join(' · ');
      }
      const plan = planLyricFlow(options.index,candidate,range);
      for (const row of plan.rows) {
        const points = row.placements.map(p => location(p.slot.carrier)+' '+p.value.text+(p.end?' → '+location(p.end.carrier):''));
        line(t('Verse')+' '+row.verse+' · '+points.join(' / ')+(row.tail?' · '+t('{count} unused attacks',{count:String(row.tail)}):''));
      }
      for (const write of plan.writes) if (write.existing) {
        conflicts=true; line(t('Existing lyric')+' · '+t('Verse')+' '+write.verse+' · '+location(write.note)+' · '+write.previous);
      }
      if (plan.writes.length) command = candidate;
    } catch (error) {
      const message = error instanceof ScoreError ? error.displayMessage : undefined;
      line(message && typeof message === 'object' ? formatScoreMessage(message) : error instanceof Error ? t(error.message) : String(error));
    }
    confirmation.hidden = !conflicts; controls();
  }
  function changed() { generation++; replace.checked=false; refresh(); }
  fields.addEventListener('input',e => { if (e.target === replace) controls(); else changed(); });
  fields.addEventListener('change',e => { if (e.target === replace) controls(); else if (e.target === range) changed(); });
  element.addEventListener('keydown',e => { if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation();e.preventDefault();options.onCancel(); } });
  refresh();
  return {
    element, category:'lyric' as const, targetId:undefined, draft, generation:() => generation,
    edits:(): LyricFlowEdit[] => command && !apply.disabled ? [{...command,...(conflicts ? {conflicts:'replace' as const} : {})}] : [],
    setBusy(value:boolean) { blocked=value; controls(); }, invalidate() { invalidated=true; replace.checked=false; controls(); },
    translate() { for (const node of element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent=t(node.dataset.label!); refresh(); },
    focus() { texts[0]?.text.focus(); }, dispose() { invalidated=true; controls(); element.remove(); },
  };
}
