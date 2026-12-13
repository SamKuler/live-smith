import { uiMessage } from '../../../i18n/ui-message.js';
import { DEFAULT_SCORE_PAGE, scorePageDimensions, type ScorePageGeometry, validateScorePageGeometry } from '../../../score/layouts.js';
import { MAX_SCORE_BLANK_PAGES, ScoreError, type ScoreLayoutInput, type ScorePageOverride, type ScorePageSettings } from '../../../score/types.js';
import { createScoreIconButton, removeScoreRowIcon } from './icon-button.js';
import { formatScoreMessage } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

const papers = [['a4', 'A4'], ['a3', 'A3'], ['letter', 'Letter'], ['legal', 'Legal']] as const;
const sides = ['top', 'right', 'bottom', 'left'] as const;
const marginLabels = { top: 'Top margin (mm)', right: 'Right margin (mm)', bottom: 'Bottom margin (mm)', left: 'Left margin (mm)' };
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
type PageFormat = Omit<ScorePageOverride, 'pageNumber'>;

function formatFields(fields: ReturnType<typeof createScorePropertyFields>) {
  const paper = fields.select('paper', papers, DEFAULT_SCORE_PAGE.paper, 'Paper');
  const orientation = fields.select('orientation', [['portrait', 'Portrait'], ['landscape', 'Landscape']], 'portrait', 'Orientation');
  function numberField(key: string, caption: string) {
    const input = fields.input(key, '', caption, 'number');
    input.min = '0'; input.step = 'any'; input.required = true;
    return input;
  }
  const margins = sides.map(side => numberField(side, marginLabels[side]));
  function load(values: Pick<PageFormat, 'orientation' | 'margins'> & { paper: PageFormat['paper'] | 'custom' }) {
    paper.value = values.paper; orientation.value = values.orientation;
    margins.forEach((input, i) => { input.value = String(values.margins[sides[i]!]); });
  }
  function value(): PageFormat {
    return {
      paper: paper.value === 'custom' ? DEFAULT_SCORE_PAGE.paper : paper.value as PageFormat['paper'],
      orientation: orientation.value as PageFormat['orientation'],
      margins: { top: margins[0]!.valueAsNumber, right: margins[1]!.valueAsNumber, bottom: margins[2]!.valueAsNumber, left: margins[3]!.valueAsNumber },
    };
  }
  return { paper, orientation, margins, numberField, load, value };
}

export function createLayoutPageFields(parent: HTMLElement, geometry: ScorePageGeometry,
  layout: ScoreLayoutInput, refresh: () => void) {
  const fields = createScorePropertyFields(parent, 'layout');
  const format = formatFields(fields);
  const orientation = geometry.width > geometry.height ? 'landscape' : 'portrait';
  const imported = papers.find(([paper]) => {
    const size = scorePageDimensions({ paper, orientation });
    return Math.abs(size.width - geometry.width) < 0.5 && Math.abs(size.height - geometry.height) < 0.5;
  });
  const { paper, numberField } = format;
  if (!imported) {
    const custom = document.createElement('option');
    custom.value = 'custom';
    custom.textContent = `${Number(geometry.width.toFixed(2))} × ${Number(geometry.height.toFixed(2))} mm`;
    paper.prepend(custom);
  }
  const staffSize = numberField('staff-size', 'Staff size (mm)'), distance = numberField('system-distance', 'System distance (mm)');
  const geometryFields = [format.orientation, ...format.margins, staffSize, distance];
  let edited = !!layout.page;
  function loadPage(page?: ScorePageSettings) {
    format.load(page ?? { paper: imported?.[0] ?? 'custom', orientation, margins: geometry.margins });
    staffSize.value = String(page?.staffSize ?? geometry.staffSize);
    distance.value = String(page?.systemDistance ?? geometry.systemDistance);
  }
  loadPage(layout.page);
  const reset = fields.button('Use document page settings', () => { edited = false; loadPage(); refresh(); }, parent);
  function changePage() { edited = paper.value !== 'custom'; if (!edited) loadPage(); }
  for (const field of [paper, ...geometryFields]) {
    field.addEventListener('input', changePage);
    field.addEventListener('change', changePage);
  }
  const cover = fields.input('cover', '', 'Cover page', 'checkbox');
  cover.checked = !!layout.frontMatter?.cover;
  const blankPages = numberField('blank-pages', 'Blank pages before music');
  blankPages.step = '1'; blankPages.max = String(MAX_SCORE_BLANK_PAGES);
  blankPages.value = String(layout.frontMatter?.blankPages ?? 0);

  function value(): ScorePageSettings {
    return { ...format.value(), staffSize: staffSize.valueAsNumber, systemDistance: distance.valueAsNumber };
  }
  function update() {
    for (const control of geometryFields) control.disabled ||= paper.value === 'custom';
    reset.disabled ||= !edited;
  }
  return { paper, cover, blankPages, update, value, local: () => edited ? value() : undefined };
}

export function createLayoutPageOverrides(parent: HTMLElement, saved: readonly ScorePageOverride[] | undefined,
  defaults: ReturnType<typeof createLayoutPageFields>, refresh: () => void) {
  const container = document.createElement('div'); container.className = 'score-layout-breaks'; parent.append(container);
  const rows = new Set<ReturnType<typeof addRow>>();
  function addRow(page: ScorePageOverride) {
    const row = document.createElement('div'); row.className = 'score-layout-fields score-layout-page';
    const fields = createScorePropertyFields(row, 'layout-override');
    const number = fields.input('number', String(page.pageNumber), 'Page number', 'number');
    number.min = '1'; number.max = String(Number.MAX_SAFE_INTEGER); number.required = true;
    const role = document.createElement('span'); role.className = 'score-layout-page-role';
    number.before(role);
    const format = formatFields(fields); format.load(page);
    const remove = createScoreIconButton(t('Remove page override'), removeScoreRowIcon);
    remove.dataset.iconLabel = 'Remove page override';
    remove.addEventListener('click', () => { rows.delete(controls); row.remove(); refresh(); add.focus(); });
    const hint = document.createElement('output'); hint.className = 'score-layout-target-hint'; hint.setAttribute('role', 'status');
    row.append(remove, hint); container.append(row);
    const controls = { number, role, hint, value: () => ({ pageNumber: number.valueAsNumber, ...format.value() }) };
    rows.add(controls);
    return controls;
  }
  saved?.forEach(addRow);
  const add = createScorePropertyFields(parent, 'layout-override').button('Add page override', () => {
    const taken = new Set([...rows].map(row => row.number.valueAsNumber));
    let pageNumber = 1;
    while (taken.has(pageNumber)) pageNumber++;
    const { number } = addRow({ ...defaults.value(), pageNumber });
    refresh(); number.focus(); number.select();
  }, parent);

  function update(included: boolean) {
    if (!rows.size) return true;
    const { cover, blankPages } = defaults;
    const seen = new Set<number>(), base = defaults.value();
    const frontCount = Number(cover.checked) + blankPages.valueAsNumber;
    let valid = true;
    for (const row of rows) {
      const page = row.value(), n = page.pageNumber;
      row.role.textContent = !included || !row.number.validity.valid || !blankPages.validity.valid ? ''
        : cover.checked && n === 1 ? t('Cover page') : n <= frontCount ? t('Blank page')
        : formatScoreMessage(uiMessage('Music page {number}', { number: n - frontCount }));
      let issue = '';
      if (included) {
        if (!row.number.validity.valid) issue = t('Enter a positive whole page number.');
        else if (seen.has(n)) issue = t('Choose each page once.');
        else {
          try { validateScorePageGeometry({ ...base, ...scorePageDimensions(page), margins: page.margins }); }
          catch (error) {
            if (!(error instanceof ScoreError)) throw error;
            issue = formatScoreMessage(error.displayMessage);
          }
        }
      }
      seen.add(n);
      row.hint.hidden = !issue; row.hint.textContent = issue;
      if (issue) valid = false;
    }
    return valid;
  }
  function value() {
    if (!rows.size) return;
    return [...rows].map(row => row.value()).sort((a, b) => a.pageNumber - b.pageNumber);
  }
  return { update, value };
}
