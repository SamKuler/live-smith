import { uiMessage } from '../../../i18n/ui-message.js';
import { scoreMeasureChoices } from './property-fields.js';
import { createScoreIconButton, removeScoreRowIcon } from './icon-button.js';
import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID, scorePageDimensions } from '../../../score/layouts.js';
import { MAX_MEASURE_SPACING_PERCENT, MAX_SCORE_BLANK_PAGES, MIN_MEASURE_SPACING_PERCENT } from '../../../score/types.js';
import type { ScoreLayoutBreak, ScoreLayoutEdit, ScoreLayoutInput, ScoreLayoutPartChoice, ScoreLayoutPartSelection, ScoreLayoutRead, ScoreLayoutRowPosition, ScoreLayoutTarget, ScorePageSettings, ScorePart, StoredScoreLayout } from '../../../score/types.js';
import { resolveScorePageGeometry } from '../notation/layout-rendering.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { sameJsonData } from '../wire-contracts/primitives.js';
import { disambiguateScoreLabels, formatScoreMessage, scorePartLabel } from './labels.js';

const papers = ['a4', 'a3', 'letter', 'legal'] as const;
const sides = ['top', 'right', 'bottom', 'left'] as const;
const localFields = ['partIds', 'partSelections', 'frontMatter', 'breaks', 'measureSpacing', 'multiMeasureRests'] as const;
type LocalLayoutValues = { [Key in (typeof localFields)[number] | 'name']: ScoreLayoutInput[Key] };
const originalPosition = 'original-position';
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function createLayoutProperties(options: {
  item: ScoreLayoutRead; creating: boolean; parts: readonly ScorePart[]; partChoices: readonly ScoreLayoutPartChoice[]; xml: string; targets: readonly StoredScoreLayout[];
  onApply(edits: readonly ScoreLayoutEdit[]): void; onCancel(): void; onRemove(): void;
}) {
  const { item: { layout, positions }, parts } = options;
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
  function checkChoice(parent: HTMLElement, name: string, id: string, text: string, selected: boolean) {
    const check = document.createElement('input');
    check.type = 'checkbox'; check.name = name; check.value = id; check.checked = selected;
    const field = document.createElement('label'), caption = document.createElement('span');
    caption.textContent = text;
    field.append(check, caption); parent.append(field);
    return { check, caption };
  }
  const name = document.createElement('input'); name.name = 'layout-name'; name.value = layout.name; name.maxLength = 256; name.required = true;
  if (!full) label(element, 'Layout name', name);
  const choices = group('Visible parts'); choices.details.hidden = full; choices.details.open = options.creating;
  const all = document.createElement('input'); all.type = 'checkbox'; all.checked = !layout.partIds; all.name = 'layout-all-parts'; label(choices.fields, 'All parts', all);
  choices.fields.classList.add('score-layout-parts');
  const choiceByPart = new Map(options.partChoices.map(choice => [choice.partId, choice.staves]));
  const savedByPart = new Map(layout.partSelections?.map(selection => [selection.partId, selection.staves]));
  const translations: (() => void)[] = [];
  function branch(parent: HTMLElement) {
    const details = document.createElement('details'), summary = document.createElement('summary');
    const children = document.createElement('div'); children.className = 'score-layout-children';
    details.append(summary, children); parent.append(details);
    return { summary, children };
  }
  const partChecks = full ? [] : parts.map(part => {
    const selected = !layout.partIds || layout.partIds.includes(part.id);
    const saved = savedByPart.get(part.id);
    const staves = choiceByPart.get(part.id) ?? [];
    const partRow = staves.length ? branch(choices.fields) : undefined;
    const { check } = checkChoice(partRow?.summary ?? choices.fields, 'layout-part', part.id, scorePartLabel(parts, part.id), selected);
    let restricted = selected && !!saved;
    const rows = staves.map(({ staff, voices }) => {
      const savedStaff = saved?.find(row => row.staff === staff);
      const voiceIds = [...new Set([...voices, ...(savedStaff?.voices ?? [])])].sort();
      const staffRow = voiceIds.length ? branch(partRow!.children) : undefined;
      const whole = selected && (!restricted || !!savedStaff);
      const { check, caption } = checkChoice(staffRow?.summary ?? partRow!.children, 'layout-staff', String(staff), '', whole);
      translations.push(() => { caption.textContent = formatScoreMessage(uiMessage('Staff {staff}', { staff: String(staff) })); });
      let staffRestricted = whole && !!savedStaff?.voices;
      const voiceChecks = voiceIds.map(voice => {
        const { check, caption } = checkChoice(staffRow!.children, 'layout-voice', voice, '', whole && (!savedStaff?.voices || savedStaff.voices.includes(voice)));
        translations.push(() => { caption.textContent = formatScoreMessage(uiMessage('Voice {voice}', { voice })); });
        return check;
      });
      staffRow?.children.addEventListener('change', () => {
        staffRestricted = voiceChecks.some(voice => voice.checked);
        check.checked = false;
        sync();
        changed();
      });
      const included = () => check.checked || check.indeterminate;
      function sync() {
        check.indeterminate = staffRestricted;
        if (staffRestricted) check.checked = false;
      }
      function setWhole(include: boolean) {
        staffRestricted = false; check.checked = include; sync();
        for (const voice of voiceChecks) voice.checked = include;
      }
      check.addEventListener('change', () => { setWhole(check.checked); changed(); });
      // An explicit set remains a restriction even when it includes every known voice.
      sync();
      function value() {
        return { staff, ...(staffRestricted ? { voices: voiceChecks.filter(check => check.checked).map(check => check.value) } : {}) };
      }
      return { included, setWhole, value };
    });
    const included = () => check.checked || check.indeterminate;
    function sync() {
      check.indeterminate = restricted;
      if (restricted) check.checked = false;
    }
    function changed() {
      restricted = rows.some(row => row.included());
      check.checked = false;
      sync();
      if (!included()) all.checked = false;
      syncParts();
    }
    function setWhole(include: boolean) {
      restricted = false; check.checked = include; sync();
      for (const row of rows) row.setWhole(include);
    }
    check.addEventListener('change', () => {
      setWhole(check.checked);
      if (!included()) all.checked = false;
      syncParts();
    });
    sync();
    function selection(): ScoreLayoutPartSelection | undefined {
      if (restricted) return { partId: part.id, staves: rows.filter(row => row.included()).map(row => row.value()) };
    }
    return { included, setWhole, selection };
  });
  for (const translate of translations) translate();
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
  function numberField(key: string, caption: string) {
    const input = document.createElement('input'); input.type = 'number'; input.name = 'layout-' + key; input.min = '0'; input.step = 'any'; input.required = true;
    label(page.fields, caption, input); return input;
  }
  const marginLabels = { top: 'Top margin (mm)', right: 'Right margin (mm)', bottom: 'Bottom margin (mm)', left: 'Left margin (mm)' };
  const margins = sides.map(side => numberField(side, marginLabels[side]));
  const staffSize = numberField('staff-size', 'Staff size (mm)'), distance = numberField('system-distance', 'System distance (mm)');
  const geometryFields = [orientation, ...margins, staffSize, distance];
  let pageOverride = !!layout.page;
  function loadPage(saved?: ScorePageSettings) {
    const values = saved ?? geometry;
    paper.value = saved?.paper ?? importedPaper ?? 'custom'; orientation.value = saved?.orientation ?? direction;
    margins.forEach((input, i) => { input.value = String(values.margins[sides[i]!]); });
    staffSize.value = String(values.staffSize); distance.value = String(values.systemDistance);
  }
  loadPage(layout.page);
  const resetPage = action(page.fields, 'Use document page settings', () => { pageOverride = false; loadPage(); refresh(); });
  function changePage() { pageOverride = paper.value !== 'custom'; if (!pageOverride) loadPage(); }
  for (const field of [paper, ...geometryFields]) {
    field.addEventListener('input', changePage);
    field.addEventListener('change', changePage);
  }
  const cover = document.createElement('input');
  cover.type = 'checkbox'; cover.name = 'layout-cover'; cover.checked = !!layout.frontMatter?.cover;
  label(page.fields, 'Cover page', cover);
  const blankPages = numberField('blank-pages', 'Blank pages before music');
  blankPages.step = '1'; blankPages.max = String(MAX_SCORE_BLANK_PAGES);
  blankPages.value = String(layout.frontMatter?.blankPages ?? 0);

  const targets = options.targets.length > 1 ? group('Apply page settings to…') : undefined;
  targets?.fields.classList.add('score-layout-targets');
  const targetFields = targets ? options.targets.map(target => ({
    target, ...checkChoice(targets.fields, 'layout-target', target.id, '', target.id === layout.id),
  })) : [];
  const currentTarget = targetFields.find(({ target }) => target.id === layout.id);
  const includesCurrent = () => currentTarget?.check.checked ?? true;
  function translateTargets() {
    const captions = disambiguateScoreLabels(targetFields.map(({ target }) => target.id === FULL_SCORE_LAYOUT_ID ? t('Full score') : target.name));
    targetFields.forEach(({ caption }, index) => { caption.textContent = captions[index]!; });
  }
  translateTargets();
  const paperHint = document.createElement('div');
  const paperHintText = 'Choose a standard paper size to apply page settings to other layouts.';
  paperHint.dataset.label = paperHintText; paperHint.textContent = t(paperHintText);
  paperHint.className = 'score-layout-target-hint'; paperHint.setAttribute('role', 'status');
  targets?.fields.append(paperHint);

  const breaks = group('System and page breaks');
  const customBreaks = document.createElement('input'); customBreaks.type = 'checkbox'; customBreaks.name = 'layout-custom-breaks'; customBreaks.checked = !!layout.breaks;
  label(breaks.fields, 'Set layout breaks', customBreaks);
  const rows = document.createElement('div'); rows.className = 'score-layout-breaks'; breaks.fields.append(rows);
  const visible = () => parts.filter((_, i) => full || partChecks[i]!.included());
  const spacing = group('Measure spacing');
  const spacingRows = document.createElement('div'); spacingRows.className = rows.className; spacing.fields.append(spacingRows);
  const rests=group('Multi-measure rests');
  const autoRests=document.createElement('input'); autoRests.type='checkbox'; autoRests.name='layout-multi-rests'; autoRests.checked=!!layout.multiMeasureRests;
  label(rests.fields,'Combine silent measures',autoRests);
  const splitRows=document.createElement('div'); splitRows.className=rows.className; rests.fields.append(splitRows);
  const boundaries = new WeakMap<Element, {
    position(): { target: ScoreLayoutTarget } | { partId: string; measureIndex: number };
    original: ScoreLayoutRowPosition | undefined;
    translate(): void;
  }>();
  type SavedBoundary = { target: ScoreLayoutTarget; kind?: ScoreLayoutBreak['kind']; percent?: number };
  function addBoundary(parent: HTMLElement, mark?: SavedBoundary, position?: ScoreLayoutRowPosition) {
    const split = parent === splitRows, spaced = parent === spacingRows;
    const prefix = split ? 'rest-split' : spaced ? 'measure-spacing' : 'break';
    const row = document.createElement('div'); row.className = 'score-layout-fields';
    const part = document.createElement('select'); part.name = prefix+'-part'; part.dataset.boundaryPart='';
    for (const item of visible()) part.append(option(item.id, scorePartLabel(parts, item.id), false));
    if (position) part.value = position.partId;
    label(row,'Part',part);
    const measure = document.createElement('select'); measure.name = prefix + '-measure';
    const base = split ? 0 : 1;
    const choices = scoreMeasureChoices(measure, { base });
    const savedMeasure = position?.measureIndex === undefined ? undefined : String(position.measureIndex + base);
    const original = position && option(originalPosition, '', false);
    function sync(value: string) {
      choices(parts.find(item => item.id === part.value), value);
      if (original && position) {
        if (part.value === position.partId) {
          const bar = savedMeasure && Array.from(measure.options).find(item => item.value === savedMeasure)?.text;
          original.textContent = formatScoreMessage(bar
            ? uiMessage('{measure} · Original · {position}', { measure: bar, position: position.positionLabel })
            : position.positionLabel);
          if (!original.parentElement) measure.options[0]!.after(original);
          measure.value = value;
        } else original.remove();
      }
      if (measure.selectedIndex < 0) measure.value = '';
    }
    sync(original ? originalPosition : String(base));
    part.addEventListener('change', () => sync(''));
    boundaries.set(row, {
      original: position,
      position: () => mark && measure.value === originalPosition
        ? { target: mark.target } : { partId: part.value, measureIndex: Number(measure.value) - base },
      translate: () => sync(measure.value),
    });
    label(row, split ? 'Split before measure' : 'Measure', measure);
    if (spaced) {
      const percent = document.createElement('input');
      percent.type = 'number'; percent.name = 'measure-spacing-percent'; percent.required = true;
      percent.min = String(MIN_MEASURE_SPACING_PERCENT); percent.max = String(MAX_MEASURE_SPACING_PERCENT);
      percent.value = String(mark?.percent ?? 125);
      label(row, 'Spacing (%)', percent);
    } else if (!split) {
      const kind=document.createElement('select'); kind.name='break-kind'; kind.append(option('system','System break'),option('page','Page break')); kind.value=mark?.kind ?? 'system';
      label(row,'Break',kind);
    }
    const removeLabel = split ? 'Remove rest split' : spaced ? 'Remove measure spacing' : 'Remove break';
    const remove = createScoreIconButton(t(removeLabel), removeScoreRowIcon);
    remove.dataset.iconLabel = removeLabel;
    remove.addEventListener('click', () => { row.remove(); refresh(); (split ? addSplit : spaced ? addSpacing : add).focus(); });
    row.append(remove); parent.append(row); return part;
  }
  layout.breaks?.forEach((mark, index) => addBoundary(rows, mark, positions.breaks[index]!));
  layout.measureSpacing?.forEach((mark, index) => addBoundary(spacingRows, mark, positions.measureSpacing![index]!));
  layout.multiMeasureRests?.splitBefore.forEach((mark, index) => addBoundary(splitRows, mark, positions.splitBefore[index]!));
  const add=action(breaks.fields,'Add break',()=>{const part=addBoundary(rows);refresh();part.focus();});
  const addSplit=action(rests.fields,'Add rest split',()=>{const part=addBoundary(splitRows);refresh();part.focus();});
  const addSpacing = action(spacing.fields, 'Add measure spacing', () => { const part = addBoundary(spacingRows); refresh(); part.focus(); });
  const spacingHint = document.createElement('output');
  spacingHint.className = 'score-layout-target-hint'; spacingHint.setAttribute('role', 'status'); spacing.fields.append(spacingHint);
  function syncParts() {
    const members = visible();
    for (const node of element.querySelectorAll<HTMLSelectElement>('[data-boundary-part]')) {
      const old = node.value, row = node.parentElement!.parentElement!;
      row.hidden = !members.some(part => part.id === old);
      // Keep the draft anchor available if its part is selected again.
      if (row.hidden) continue;
      node.replaceChildren(...members.map(part => option(part.id, scorePartLabel(parts, part.id), false))); node.value = old;
    }
    refresh();
  }
  all.addEventListener('change', () => {
    if (all.checked) for (const part of partChecks) part.setWhole(true);
    syncParts();
  });
  const buttons = document.createElement('div'); buttons.className = 'score-property-group'; element.append(buttons);
  const apply = action(buttons, 'Apply'); apply.type = 'submit';
  action(buttons, 'Cancel', options.onCancel);
  const removeLayout = !options.creating && !full ? action(buttons, 'Delete layout', options.onRemove) : undefined;
  let busy = false;
  function pageValue(): ScorePageSettings | undefined {
    if (paper.value === 'custom') return;
    return {
      paper: paper.value as ScorePageSettings['paper'], orientation: orientation.value as ScorePageSettings['orientation'],
      margins: { top: margins[0]!.valueAsNumber, right: margins[1]!.valueAsNumber, bottom: margins[2]!.valueAsNumber, left: margins[3]!.valueAsNumber },
      staffSize: staffSize.valueAsNumber, systemDistance: distance.valueAsNumber,
    };
  }
  function visibleRows(container: HTMLElement) {
    return [...container.children].filter(row => !row.hasAttribute('hidden'));
  }
  function spacingIssue() {
    const seen = new Set<string>();
    for (const row of visibleRows(spacingRows)) {
      const boundary = boundaries.get(row)!, ref = boundary.position();
      if (!row.querySelector<HTMLSelectElement>('[name=measure-spacing-measure]')!.value) return t('Choose a measure');
      if (!row.querySelector<HTMLInputElement>('[name=measure-spacing-percent]')!.validity.valid)
        return formatScoreMessage(uiMessage('Enter a whole percentage from {min} to {max}.', {
          min: MIN_MEASURE_SPACING_PERCENT, max: MAX_MEASURE_SPACING_PERCENT,
        }));
      if ('target' in ref && boundary.original?.foldedPass) continue;
      const position = 'target' in ref ? boundary.original : ref;
      if (position?.measureIndex === undefined) continue;
      const key = JSON.stringify([position.partId, position.measureIndex]);
      if (seen.has(key)) return t('Choose each measure once per part.');
      seen.add(key);
    }
    return '';
  }
  function localValues(): LocalLayoutValues {
    const partIds = full || all.checked ? undefined : visible().map(part => part.id);
    const breaks = customBreaks.checked ? visibleRows(rows).map(row => ({
      ...boundaries.get(row)!.position(),
      kind: row.querySelector<HTMLSelectElement>('[name=break-kind]')!.value as ScoreLayoutBreak['kind'],
    })) : undefined;
    const spacing = visibleRows(spacingRows).map(row => ({
      ...boundaries.get(row)!.position(), percent: row.querySelector<HTMLInputElement>('[name=measure-spacing-percent]')!.valueAsNumber,
    }));
    const multiMeasureRests = autoRests.checked ? {
      splitBefore: visibleRows(splitRows).map(row => boundaries.get(row)!.position()),
    } : undefined;
    const selections = partChecks.flatMap(part => part.selection() ?? []);
    const count = blankPages.valueAsNumber;
    const frontMatter: ScoreLayoutInput['frontMatter'] = cover.checked || count
      ? { ...(cover.checked && { cover: true }), ...(count && { blankPages: count }) } : undefined;
    return { name: name.value, partIds, partSelections: selections.length ? selections : undefined, frontMatter, breaks,
      measureSpacing: spacing.length ? spacing : undefined, multiMeasureRests };
  }
  const initialLocal = localValues();
  function value(pageSettings = pageOverride ? pageValue() : undefined): ScoreLayoutInput {
    const current = localValues();
    const result: ScoreLayoutInput = { ...layout };
    if (options.creating || current.name !== initialLocal.name) result.name = current.name.trim();
    for (const key of localFields) applyLocalField(key);
    if (pageSettings) result.page = pageSettings;
    else delete result.page;
    return result;

    function applyLocalField<Key extends typeof localFields[number]>(key: Key) {
      const next = current[key];
      if (sameJsonData(next, initialLocal[key])) return;
      if (next === undefined) delete result[key];
      else result[key] = next;
    }
  }
  function selectedOtherLayouts() {
    return targetFields.filter(({ check, target }) => check.checked && target.id !== layout.id).map(({ target }) => target);
  }
  function edits(otherLayouts: readonly StoredScoreLayout[]): ScoreLayoutEdit[] {
    const current = includesCurrent();
    if (current && (!visible().length || !full && !name.value.trim() || !blankPages.validity.valid)) return [];
    if (!otherLayouts.length) {
      if (!current) return [];
      const next = value();
      return options.creating || !sameJsonData(layout, next) ? [{ type: 'set-layout', layout: next }] : [];
    }
    const shared = pageValue();
    if (!shared) return [];
    const previous = current ? [layout, ...otherLayouts] : otherLayouts;
    const next = [...(current ? [value(shared)] : []), ...otherLayouts.map(target => ({ ...target, page: shared }))];
    if (sameJsonData(previous, next)) return [];
    return next.map(layout => ({ type: 'set-layout', layout }));
  }
  function refresh() {
    for (const control of element.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>('button,input,select')) control.disabled = busy;
    for (const control of geometryFields) control.disabled ||= paper.value === 'custom';
    resetPage.disabled ||= !pageOverride;
    const hasVisibleParts = visible().length > 0;
    for (const [container, enabled, addBoundary] of [[rows, customBreaks.checked, add], [spacingRows, true, addSpacing], [splitRows, autoRests.checked, addSplit]] as const) {
      container.hidden = addBoundary.hidden = !enabled;
      addBoundary.disabled ||= !hasVisibleParts;
      for (const row of container.children) {
        if (enabled && !row.hasAttribute('hidden')) continue;
        for (const control of row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button')) control.disabled = true;
      }
    }
    if (!includesCurrent()) {
      name.disabled = cover.disabled = blankPages.disabled = true;
      if (removeLayout) removeLayout.disabled = true;
      for (const group of [choices, breaks, spacing, rests]) {
        for (const control of group.fields.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('input,button,select')) control.disabled = true;
      }
    }
    const otherLayouts = selectedOtherLayouts();
    paperHint.hidden = !otherLayouts.length || paper.value !== 'custom';
    const issue = includesCurrent() ? spacingIssue() : '';
    spacingHint.hidden = !issue; spacingHint.textContent = issue;
    apply.disabled ||= !!issue || !edits(otherLayouts).length;
  }
  element.addEventListener('input', refresh); element.addEventListener('change', refresh);
  element.addEventListener('submit', event => {
    event.preventDefault();
    if (apply.disabled || !element.reportValidity()) return;
    const batch = edits(selectedOtherLayouts());
    if (batch.length) options.onApply(batch);
  });
  element.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !isImeKeyboardEvent(event) && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
  });
  refresh();
  return { element, translate() {
    for (const translate of translations) translate();
    translateTargets();
    for (const row of [...rows.children, ...spacingRows.children, ...splitRows.children]) boundaries.get(row)!.translate();
    refresh();
  }, focus() { (full ? paper : name).focus({ preventScroll: true }); }, setBusy(value: boolean) { busy = value; refresh(); } };
}
