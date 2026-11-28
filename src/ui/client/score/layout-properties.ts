import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID, scorePageDimensions } from '../../../score/layouts.js';
import type { ScoreLayout, ScoreLayoutBreak, ScoreLayoutMeasureRef, ScorePageSettings, ScorePart } from '../../../score/types.js';
import { resolveScorePageGeometry } from '../notation/layout-rendering.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { scorePartLabel } from './labels.js';

const papers = ['a4', 'a3', 'letter', 'legal'] as const;
const sides = ['top', 'right', 'bottom', 'left'] as const;
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function createLayoutProperties(options: {
  layout: ScoreLayout; creating: boolean; parts: readonly ScorePart[]; xml: string;
  onApply(layout: ScoreLayout): void; onCancel(): void; onRemove(): void;
}) {
  const { layout, parts } = options;
  const full = layout.id === FULL_SCORE_LAYOUT_ID;
  const element = document.createElement('form');
  element.className = 'score-note-properties score-layout-properties';
  function label(parent: HTMLElement, text: string, control: HTMLElement) {
    const field = document.createElement('label'), title = document.createElement('span');
    title.dataset.label = text; title.textContent = t(text); field.append(title, control); parent.append(field);
    return field;
  }
  function option(value: string, text: string, translated = true) {
    const node = document.createElement('option'); node.value = value; node.textContent = translated ? t(text) : text;
    if (translated) node.dataset.label = text;
    return node;
  }
  function group(title: string) {
    const details = document.createElement('details'), summary = document.createElement('summary'), fields = document.createElement('div');
    summary.dataset.label = title; summary.textContent = t(title); fields.className = 'score-layout-fields';
    details.append(summary, fields); element.append(details); return { details, fields };
  }
  function action(parent: HTMLElement, text: string, handler?: () => void) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary';
    button.dataset.label = text; button.textContent = t(text); if (handler) button.addEventListener('click', handler); parent.append(button); return button;
  }
  const name = document.createElement('input'); name.name = 'layout-name'; name.value = layout.name; name.maxLength = 256; name.required = true;
  if (!full) label(element, 'Layout name', name);
  const choices = group('Visible parts'); choices.details.hidden = full; choices.details.open = options.creating;
  const all = document.createElement('input'); all.type = 'checkbox'; all.checked = !layout.partIds; all.name = 'layout-all-parts'; label(choices.fields, 'All parts', all);
  const checks = parts.map(part => {
    const check = document.createElement('input'); check.type = 'checkbox'; check.value = part.id; check.name = 'layout-part';
    check.checked = !layout.partIds || layout.partIds.includes(part.id);
    const field = document.createElement('label'); field.append(check, scorePartLabel(parts, part.id)); choices.fields.append(field); return check;
  });
  const page = group('Page settings'); page.details.open = !options.creating;
  const geometry = resolveScorePageGeometry(options.xml);
  const direction = geometry.width > geometry.height ? 'landscape' : 'portrait';
  const importedPaper = papers.find(paper => {
    const size = scorePageDimensions({ ...DEFAULT_SCORE_PAGE, paper, orientation: direction });
    return Math.abs(size.width - geometry.width) < 0.5 && Math.abs(size.height - geometry.height) < 0.5;
  });
  const paper = document.createElement('select'); paper.name = 'layout-paper';
  if (!importedPaper) paper.append(option('custom', `${Number(geometry.width.toFixed(2))} × ${Number(geometry.height.toFixed(2))} mm`, false));
  for (const value of papers) paper.append(option(value, value === 'letter' ? 'Letter' : value === 'legal' ? 'Legal' : value.toUpperCase()));
  label(page.fields, 'Paper', paper);
  const orientation = document.createElement('select'); orientation.name = 'layout-orientation'; orientation.append(option('portrait', 'Portrait'), option('landscape', 'Landscape')); label(page.fields, 'Orientation', orientation);
  function length(key: string, caption: string) {
    const input = document.createElement('input'); input.type = 'number'; input.name = 'layout-' + key; input.min = '0'; input.step = 'any'; input.required = true;
    label(page.fields, caption, input); return input;
  }
  const marginLabels = { top: 'Top margin (mm)', right: 'Right margin (mm)', bottom: 'Bottom margin (mm)', left: 'Left margin (mm)' };
  const margins = sides.map(side => length(side, marginLabels[side]));
  const staffSize = length('staff-size', 'Staff size (mm)'), distance = length('system-distance', 'System distance (mm)');
  let pageOverride = !!layout.page;
  function loadPage(saved?: ScorePageSettings) {
    const values = saved ?? geometry;
    paper.value = saved?.paper ?? importedPaper ?? 'custom'; orientation.value = saved?.orientation ?? direction;
    margins.forEach((input, i) => { input.value = String(values.margins[sides[i]!]); });
    staffSize.value = String(values.staffSize); distance.value = String(values.systemDistance);
  }
  loadPage(layout.page);
  const resetPage = action(page.fields, 'Use document page settings', () => { pageOverride = false; loadPage(); refresh(); });
  function changePage() { pageOverride = paper.value !== 'custom'; if (!pageOverride) loadPage(); refresh(); }
  page.fields.addEventListener('input', changePage); page.fields.addEventListener('change', changePage);

  const breaks = group('System and page breaks');
  const customBreaks = document.createElement('input'); customBreaks.type = 'checkbox'; customBreaks.name = 'layout-custom-breaks'; customBreaks.checked = !!layout.breaks;
  label(breaks.fields, 'Set layout breaks', customBreaks);
  const rows = document.createElement('div'); rows.className = 'score-layout-breaks'; breaks.fields.append(rows);
  const visible = () => parts.filter((_, i) => full || all.checked || checks[i]!.checked);
  const rests=group('Multi-measure rests');
  const autoRests=document.createElement('input'); autoRests.type='checkbox'; autoRests.name='layout-multi-rests'; autoRests.checked=!!layout.multiMeasureRests;
  label(rests.fields,'Combine silent measures',autoRests);
  const splitRows=document.createElement('div'); splitRows.className=rows.className; rests.fields.append(splitRows);
  function addBoundary(parent:HTMLElement,mark?:ScoreLayoutMeasureRef|ScoreLayoutBreak) {
    const split=parent===splitRows, prefix=split?'rest-split':'break';
    const row = document.createElement('div'); row.className = 'score-layout-fields';
    const part = document.createElement('select'); part.name = prefix+'-part'; part.dataset.boundaryPart='';
    for (const item of visible()) part.append(option(item.id, scorePartLabel(parts, item.id), false));
    if (mark) part.value = mark.partId;
    label(row,'Part',part);
    if (split) {
      const measure=document.createElement('select'); measure.name=prefix+'-measure';
      const loadMeasures=()=>{
        const bars=parts.find(p=>p.id===part.value)?.measures??[];
        measure.replaceChildren(...bars.map((bar,i)=>option(String(i),bar.number===String(i+1)?bar.number:bar.number+' ('+(i+1)+')',false)));
      };
      loadMeasures(); measure.value=String(mark?.measureIndex??0); part.addEventListener('change',loadMeasures);
      label(row,'Split before measure',measure);
    } else {
      const measure=document.createElement('input'); measure.type='number'; measure.name='break-measure'; measure.min='1'; measure.step='1'; measure.required=true; measure.value=String((mark?.measureIndex??0)+1);
      const kind=document.createElement('select'); kind.name='break-kind'; kind.append(option('system','System break'),option('page','Page break')); kind.value=mark && 'kind' in mark?mark.kind:'system';
      label(row,'Measure',measure); label(row,'Break',kind);
    }
    const removeLabel=split?'Remove rest split':'Remove break';
    const remove=document.createElement('button');
    remove.type='button'; remove.className='icon-button action-tooltip';
    remove.dataset.iconLabel=removeLabel; remove.dataset.tooltip=t(removeLabel);
    remove.setAttribute('aria-label',t(removeLabel)); remove.textContent='×';
    remove.addEventListener('click',()=>{row.remove();refresh();(split?addSplit:add).focus();});
    row.append(remove); parent.append(row); return part;
  }
  for (const mark of layout.breaks??[]) addBoundary(rows,mark);
  for (const mark of layout.multiMeasureRests?.splitBefore??[]) addBoundary(splitRows,mark);
  const add=action(breaks.fields,'Add break',()=>{const part=addBoundary(rows);refresh();part.focus();});
  const addSplit=action(rests.fields,'Add rest split',()=>{const part=addBoundary(splitRows);refresh();part.focus();});
  function syncParts() {
    for (const node of element.querySelectorAll<HTMLSelectElement>('[data-boundary-part]')) {
      const old = node.value;
      if (!visible().some(part => part.id === old)) { node.parentElement!.parentElement!.remove(); continue; }
      node.replaceChildren(...visible().map(part => option(part.id, scorePartLabel(parts, part.id), false))); node.value = old;
    }
    refresh();
  }
  all.addEventListener('change', syncParts);
  for (const check of checks) check.addEventListener('change', () => {
    if (all.checked) all.checked = false;
    syncParts();
  });
  all.addEventListener('change', () => { if (all.checked) for (const check of checks) check.checked = true; });
  const buttons = document.createElement('div'); buttons.className = 'score-property-group'; element.append(buttons);
  const apply = action(buttons, 'Apply'); apply.type = 'submit';
  action(buttons, 'Cancel', options.onCancel);
  if (!options.creating && !full) action(buttons, 'Delete layout', options.onRemove);
  let busy = false;
  function value(): ScoreLayout {
    const result: ScoreLayout = { id: layout.id, name: full ? layout.name : name.value.trim() };
    if (layout.hiddenWords) result.hiddenWords = layout.hiddenWords;
    if (!full && !all.checked) result.partIds = visible().map(part => part.id);
    if (pageOverride && paper.value !== 'custom') result.page = {
      paper: paper.value as ScorePageSettings['paper'], orientation: orientation.value as ScorePageSettings['orientation'],
      margins: { top: margins[0]!.valueAsNumber, right: margins[1]!.valueAsNumber, bottom: margins[2]!.valueAsNumber, left: margins[3]!.valueAsNumber },
      staffSize: staffSize.valueAsNumber, systemDistance: distance.valueAsNumber,
    };
    if (customBreaks.checked) result.breaks = [...rows.children].map(row => ({
      partId: row.querySelector<HTMLSelectElement>('[name=break-part]')!.value,
      measureIndex: row.querySelector<HTMLInputElement>('[name=break-measure]')!.valueAsNumber - 1,
      kind: row.querySelector<HTMLSelectElement>('[name=break-kind]')!.value as ScoreLayoutBreak['kind'],
    }));
    if (autoRests.checked) result.multiMeasureRests={splitBefore:[...splitRows.children].map(row=>({
      partId:row.querySelector<HTMLSelectElement>('[name=rest-split-part]')!.value,
      measureIndex:Number(row.querySelector<HTMLSelectElement>('[name=rest-split-measure]')!.value),
    }))};
    return result;
  }
  function refresh() {
    for (const control of element.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>('button,input,select')) control.disabled = busy;
    for (const control of [orientation, ...margins, staffSize, distance]) control.disabled ||= paper.value === 'custom';
    resetPage.disabled ||= !pageOverride;
    rows.hidden = add.hidden = !customBreaks.checked;
    for (const row of rows.children) {
      const id = row.querySelector<HTMLSelectElement>('select')!.value;
      row.querySelector<HTMLInputElement>('input')!.max = String(parts.find(part => part.id === id)?.measures.length ?? 0);
      for (const node of row.querySelectorAll<HTMLInputElement>('input,select,button')) node.disabled ||= !customBreaks.checked;
    }
    splitRows.hidden=addSplit.hidden=!autoRests.checked;
    for (const control of splitRows.querySelectorAll<HTMLSelectElement|HTMLButtonElement>('select,button')) control.disabled ||= !autoRests.checked;
    addSplit.disabled ||= !visible().length;
    add.disabled ||= !visible().length;
    apply.disabled ||= !visible().length || !full && !name.value.trim() || !options.creating && JSON.stringify(layout) === JSON.stringify(value());
  }
  element.addEventListener('input', refresh); element.addEventListener('change', refresh);
  element.addEventListener('submit', event => { event.preventDefault(); if (!apply.disabled && element.reportValidity()) options.onApply(value()); });
  element.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !isImeKeyboardEvent(event) && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
  });
  refresh();
  return { element, focus() { (full ? paper : name).focus({ preventScroll: true }); }, setBusy(value: boolean) { busy = value; refresh(); } };
}
