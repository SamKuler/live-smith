import type { InstrumentChoice, InstrumentDefinition, InstrumentPage, InstrumentReference, InstrumentSummary } from '../../../score/instrument-definition.js';
import { ScoreError } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { disambiguateScoreLabels } from './labels.js';
import { createNotationPresetFields } from './notation-preset-fields.js';
import { createScorePropertyFields } from './property-fields.js';

export interface NotationPresetActions {
  list(query:string,offset:number):Promise<InstrumentPage>;
  read(choice:InstrumentChoice):Promise<InstrumentDefinition>;
  save(id:string,expectedRevision:number,definition:InstrumentDefinition):Promise<InstrumentReference>;
  remove(choice:InstrumentReference):Promise<void>;
}
export function createNotationPresetBrowser(api:NotationPresetActions,onChoose:(entry:InstrumentSummary)=>void,onClose:()=>void,onRemove:(id:string)=>void) {
  const t = (key:string) => window.LiveSmithI18n?.t(key) ?? key;
  const element = document.createElement('fieldset'); element.className = 'score-preset-browser';
  const browse = document.createElement('fieldset'); browse.className = 'score-preset-list'; element.append(browse);
  const fields = createScorePropertyFields(browse,'notation-preset');
  const search = fields.input('search','','Search notation presets','search'); search.maxLength = 200;
  const results = fields.select('results',[],'','Notation presets'); results.size = 4;
  const status = document.createElement('output'); status.setAttribute('role','status');
  let entries:InstrumentSummary[] = [], offset = 0, total = 0, serial = 0, open = true, loading = false, busy = false;
  let form:ReturnType<typeof createNotationPresetFields> | undefined, row:InstrumentSummary | undefined;
  let target:InstrumentReference | undefined, copyTarget:InstrumentReference | undefined, locked = false, deleting = false;
  const prev = fields.button('Previous page',() => { void load(Math.max(0,offset-40)); },browse);
  const next = fields.button('Next page',() => { void load(offset+entries.length); },browse);
  const use = fields.button('Use preset',() => { if (row) onChoose(row); },browse);
  const create = fields.button('New preset',() => start({name:'',kind:'pitched',clefs:[{clef:'treble'}]}),browse);
  const copy = fields.button('Duplicate preset',() => { void inspect(true); },browse);
  const edit = fields.button('Edit preset',() => { void inspect(false); },browse);
  const remove = fields.button('Remove preset',() => { deleting = true; sync(); confirm.focus(); },browse);
  const confirm = fields.button('Confirm removal',() => { void drop(); },element);
  const save = fields.button('Save and use',() => { void persist(); },element);
  const compare = fields.button('Compare saved revision',() => { void review(); },element);
  const asCopy = fields.button('Save changes as a new preset',() => { void persist(true); },element);
  let conflict = false, comparison:HTMLElement | undefined, comparisonFields:ReturnType<typeof createNotationPresetFields> | undefined;
  const back = fields.button('Back to presets',reset,element);
  fields.button('Close',onClose,element); element.append(status);

  function sync() {
    element.disabled = locked || busy; browse.disabled = !!form || deleting;
    search.disabled = false; results.disabled = loading;
    prev.disabled = loading || offset === 0; next.disabled = loading || offset+entries.length >= total;
    use.disabled = copy.disabled = loading || !row; edit.disabled = remove.disabled = copy.disabled || typeof row?.choice !== 'object';
    create.disabled = false; confirm.hidden = !deleting; save.hidden = !form; back.hidden = !form && !deleting;
    compare.hidden = asCopy.hidden = !conflict || !form;
  }
  function error(reason:unknown) { if (open) status.textContent = reason instanceof Error ? reason.message : t('Choose a valid instrument definition.'); }
  function reset() {
    form?.element.remove(); form = undefined; target = copyTarget = undefined; deleting = false;
    comparison?.remove(); comparison = undefined; comparisonFields = undefined; conflict = false;
    sync(); search.focus(); void load(offset);
  }
  function newReference():InstrumentReference {
    return {instrumentId:'score-instrument_'+window.crypto.randomUUID(),instrumentRevision:0};
  }
  function start(def:InstrumentDefinition,reference?:InstrumentReference) {
    target = reference ?? newReference();
    form = createNotationPresetFields(def); element.insertBefore(form.element,save); status.textContent = ''; sync(); form.focus();
  }
  async function inspect(duplicate:boolean) {
    if (!row) return;
    const selected = row.choice;
    busy = true; sync();
    try {
      const def = await api.read(selected);
      if (!open) return;
      if (duplicate) {
        const name = typeof selected === 'string' ? t(def.name) : def.name;
        start({...def,name:window.LiveSmithI18n?.t('{name} copy',{name}) ?? `${name} copy`});
      } else start(def,typeof selected === 'string' ? undefined : selected);
    } catch (reason) { error(reason); }
    finally { busy = false; sync(); if (open) form?.focus(); }
  }
  async function review() {
    if (!target) return;
    busy = true; sync();
    try {
      const page = await api.list(target.instrumentId,0);
      const current = page.entries.find(entry => typeof entry.choice === 'object' && entry.choice.instrumentId === target?.instrumentId)?.choice;
      if (!current || typeof current === 'string') throw new Error(t('The saved preset was removed.'));
      const saved = await api.read(current);
      if (!open) return;
      comparison?.remove();
      const details = document.createElement('details'); details.open = true;
      const summary = document.createElement('summary'); summary.textContent = t('Saved revision') + ' ' + current.instrumentRevision;
      const shown = createNotationPresetFields(saved); comparisonFields = shown; shown.element.disabled = true;
      details.append(summary,shown.element); element.insertBefore(details,compare); comparison = details;
      target = current; status.textContent = t('Review both versions before saving your changes.');
    } catch (reason) { error(reason); }
    finally { busy = false; sync(); }
  }
  async function persist(asNew = false) {
    if (!target || !form) return;
    try {
      const definition = form.read(); if (!definition) return;
      busy = true; sync();
      const destination = asNew ? (copyTarget ??= newReference()) : target;
      const choice = await api.save(destination.instrumentId,destination.instrumentRevision,definition);
      if (open) onChoose({choice,name:definition.name,kind:definition.kind});
    } catch (reason) {
      if (!asNew && target.instrumentRevision > 0 && reason instanceof ScoreError && reason.code === 'revision-conflict') conflict = true;
      error(reason);
    }
    finally { busy = false; sync(); }
  }
  async function drop() {
    if (!row || typeof row.choice === 'string') return;
    busy = true; sync();
    const choice = row.choice;
    try { await api.remove(choice); if (open) { onRemove(choice.instrumentId); reset(); } }
    catch (reason) { error(reason); }
    finally { busy = false; sync(); }
  }
  async function load(at:number) {
    const current = ++serial; loading = true; sync();
    try {
      const page = await api.list(search.value,at);
      if (!open || current !== serial) return;
      if (page.offset >= page.total && page.offset > 0) { void load(0); return; }
      entries = page.entries; offset = page.offset; total = page.total;
      const labels = disambiguateScoreLabels(entries.map(entry => typeof entry.choice === 'string' ? t(entry.name) : entry.name));
      results.replaceChildren(...entries.map((_,i) => { const option = document.createElement('option'); option.value = String(i); option.textContent = labels[i]!; return option; }));
      results.selectedIndex = entries.length ? 0 : -1; row = entries[0]; status.textContent = row ? '' : t('No presets found');
    } catch (reason) { if (current === serial) { entries = []; row = undefined; results.replaceChildren(); error(reason); } }
    finally { if (current === serial) { loading = false; sync(); } }
  }
  search.addEventListener('input',() => { void load(0); });
  results.addEventListener('change',() => { row = entries[results.selectedIndex]; deleting = false; sync(); });
  element.addEventListener('keydown',event => {
    if (isImeKeyboardEvent(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) { if (form || deleting) reset(); else onClose(); } }
  });
  sync(); void load(0);
  return {element,translate() { form?.translate(); comparisonFields?.translate(); },focus:()=>search.focus(),setBusy(value:boolean) { locked=value; sync(); },
    dispose() { open=false; serial++; element.remove(); }};
}
