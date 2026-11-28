import { SCORE_TEMPLATE_PAGE_SIZE, type ScoreTemplateDetails, type ScoreTemplatePage, type ScoreTemplateReference } from '../../../score/ensemble-template-contract.js';
import { ScoreError } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { disambiguateScoreLabels, scoreNameLabels } from './labels.js';

const t = (key:string, values?:Record<string,string>) => window.LiveSmithI18n!.t(key,values);

export function showScoreTemplateDetails(parent:HTMLElement, entry:ScoreTemplateDetails | undefined) {
  parent.replaceChildren();
  parent.hidden = !entry;
  if (!entry) return;
  const version = document.createElement('p');
  version.textContent = t('{name} · revision {revision}', {name:entry.name,revision:String(entry.reference.templateRevision)});
  const parts = document.createElement('ol');
  showScoreTemplateParts(parts,entry.parts);
  parent.append(version,parts);
}

export function showScoreTemplateParts(list:HTMLOListElement, names:readonly string[]) {
  list.setAttribute('aria-label',t('Parts'));
  list.className = 'score-instrument-list';
  list.replaceChildren(...disambiguateScoreLabels(scoreNameLabels('part',names)).map(name => {
    const row = document.createElement('li'), label = document.createElement('span');
    label.textContent = name; row.append(label); return row;
  }));
}

export function createScoreTemplateBrowser(options:{
  button(label:string): HTMLButtonElement;
  field(label:string,input:HTMLElement): HTMLLabelElement;
  list(query:string,offset:number): Promise<ScoreTemplatePage>;
  read(reference:ScoreTemplateReference): Promise<ScoreTemplateDetails>;
  rename(reference:ScoreTemplateReference,name:string): Promise<void>;
  remove(reference:ScoreTemplateReference): Promise<void>;
  use(entry:ScoreTemplateDetails): void;
  back(): void;
}) {
  const element = document.createElement('section');
  element.className = 'score-new-form';
  element.hidden = true;
  const controls = document.createElement('div');
  controls.className = 'score-form-actions score-template-actions';
  const search = document.createElement('input');
  search.type = 'search'; search.name = 'score-template-search'; search.maxLength = 200;
  const results = document.createElement('select');
  results.name = 'score-template-results'; results.size = 4;
  const preview = document.createElement('div');
  const name = document.createElement('input');
  name.name = 'score-template-rename'; name.maxLength = 120; name.required = true;
  const renameField = options.field('Template name',name);
  const previous = options.button('Previous page'), next = options.button('Next page');
  const use = options.button('Use template'); use.className = 'primary';
  const rename = options.button('Rename template'), remove = options.button('Remove template');
  const cancel = options.button('Cancel'), confirm = options.button('Confirm removal'), save = options.button('Save name');
  const status = document.createElement('output'); status.setAttribute('role','status');
  controls.append(previous,next,rename,remove,cancel,confirm,save,use);
  element.append(options.field('Search score templates', search),options.field('Score templates', results),preview,renameField,status,controls);

  let page:ScoreTemplatePage | undefined, detail:ScoreTemplateDetails | undefined;
  let active = false, manage = false, loading = false, writing = false, serial = 0;
  let edit: 'rename' | 'remove' | undefined;
  function sync() {
    search.disabled = writing || !!edit;
    results.disabled = loading || writing || !!edit;
    previous.hidden = next.hidden = !page || page.total <= SCORE_TEMPLATE_PAGE_SIZE;
    previous.disabled = !page?.offset || results.disabled;
    next.disabled = !page || page.offset + page.entries.length >= page.total || results.disabled;
    rename.hidden = remove.hidden = !manage || !!edit;
    use.hidden = !!edit;
    renameField.hidden = save.hidden = edit !== 'rename';
    confirm.hidden = edit !== 'remove';
    use.disabled = rename.disabled = remove.disabled = !detail || loading || writing;
    cancel.hidden = manage && !edit;
    confirm.disabled = save.disabled = cancel.disabled = writing;
    showScoreTemplateDetails(preview,detail);
  }
  const error = (reason:unknown) => { status.textContent = reason instanceof Error ? reason.message : t('Choose a valid score template.'); };
  async function loadDetail(at:number, keepError = false) {
    const generation = ++serial, entry = page?.entries[at];
    detail = undefined; loading = !!entry; sync();
    if (!entry) return;
    try {
      const value = await options.read(entry.reference);
      if (active && generation === serial) detail = value;
    } catch (reason) {
      if (active && generation === serial && !keepError) error(reason);
    } finally {
      if (generation === serial) { loading = false; sync(); }
    }
  }
  async function load(offset:number, preferId?:string, keepError = false, query = search.value) {
    if (!keepError) status.textContent = '';
    const generation = ++serial;
    loading = true; detail = undefined; sync();
    try {
      const value = await options.list(query,offset);
      if (!active || generation !== serial) return;
      if (!value.entries.length && (offset || query !== search.value)) { void load(0,preferId,keepError); return; }
      page = value;
      const labels = disambiguateScoreLabels(value.entries.map(entry=>entry.name));
      results.replaceChildren(...value.entries.map((entry,index) => {
        const item = document.createElement('option');
        item.value = entry.reference.templateId; item.textContent = labels[index]!; return item;
      }));
      const preferred = value.entries.findIndex(entry => entry.reference.templateId === preferId);
      results.selectedIndex = value.entries.length ? Math.max(0,preferred) : -1;
      if (!value.entries.length && !keepError) status.textContent = t('No score templates found');
      await loadDetail(results.selectedIndex,keepError);
    } catch (reason) {
      if (generation === serial) { page = undefined; results.replaceChildren(); error(reason); }
    } finally {
      if (generation === serial) { loading = false; sync(); }
    }
  }
  async function change() {
    if (!detail || !edit || writing) return;
    const label = name.value.trim(), operation = edit, reference = detail.reference;
    if (operation === 'rename' && (!label || !name.reportValidity())) return;
    const generation = ++serial;
    writing = true; status.textContent = ''; sync();
    let keepError = false;
    try {
      if (operation === 'rename') await options.rename(reference,label);
      else await options.remove(reference);
    } catch (reason) {
      if (!active || generation !== serial) return;
      error(reason);
      if (!(reason instanceof ScoreError) || reason.code !== 'revision-conflict') {
        writing = false; sync(); return;
      }
      keepError = true;
    }
    if (!active || generation !== serial) return;
    edit = undefined; writing = false;
    await load(page?.offset ?? 0,reference.templateId,keepError);
    if (active && !loading) search.focus();
  }
  function back() {
    if (writing) return;
    if (!edit) { options.back(); return; }
    const trigger = edit === 'rename' ? rename : remove;
    edit = undefined; sync(); trigger.focus();
  }
  search.addEventListener('input',() => { void load(0); });
  results.addEventListener('change',() => { status.textContent = ''; void loadDetail(results.selectedIndex); });
  previous.addEventListener('click',() => { if (page) void load(Math.max(0,page.offset-SCORE_TEMPLATE_PAGE_SIZE)); });
  next.addEventListener('click',() => { if (page) void load(page.offset+page.entries.length); });
  use.addEventListener('click',() => { if (detail) options.use(detail); });
  rename.addEventListener('click',() => {
    if (!detail) return;
    edit = 'rename'; name.value = detail.name; sync(); name.focus(); name.select();
  });
  remove.addEventListener('click',() => { edit = 'remove'; sync(); confirm.focus(); });
  save.addEventListener('click',() => { void change(); }); confirm.addEventListener('click',() => { void change(); });
  cancel.addEventListener('click',back);
  name.addEventListener('keydown',event => {
    if (!isImeKeyboardEvent(event) && event.key === 'Enter') { event.preventDefault(); void change(); }
  });
  element.addEventListener('keydown',event => {
    if (!isImeKeyboardEvent(event) && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); back(); }
  });
  return {
    element, translate:sync,
    open(canManage:boolean, conflict?:{templateId:string; message:string}) {
      active = true; manage = canManage; edit = undefined; page = detail = undefined;
      element.hidden = false; search.value = ''; results.replaceChildren();
      if (conflict) status.textContent = conflict.message;
      void load(0,conflict?.templateId,!!conflict,conflict?.templateId); search.focus();
    },
    close() { active = false; ++serial; loading = writing = false; element.hidden = true; },
  };
}
