import { disambiguateScoreLabels } from './labels.js';
import { FULL_SCORE_LAYOUT_ID } from '../../../score/layouts.js';
import type { ScoreLayoutRead, ScorePart } from '../../../score/types.js';
import { SCORE_SYMBOL_CATEGORIES, SCORE_SYMBOL_CHOICES, type ScoreSymbolCatalogChoice } from './symbol-catalog.js';
import { createScoreSymbolPalette } from './symbol-palette.js';
import { createScoreSymbolPreview } from './symbol-preview.js';

let sidebarSequence = 0;
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
const SOURCE_SYMBOL_CHOICES = SCORE_SYMBOL_CHOICES.filter(choice => choice.kind !== 'project-tempo' && choice.kind !== 'project-meter');

export function createScoreSidebar(options: {
  button: HTMLButtonElement; sourcePicker: HTMLSelectElement;
  context?: HTMLElement;
  onOpen(value: boolean): void; onChoose(choice: ScoreSymbolCatalogChoice, preview: HTMLElement): void; onPart(id: string): void;
  onTiming(id: string): void; onLayout(id: string): void;
}) {
  const element = document.createElement('aside'); element.className = 'score-sidebar'; element.id = `score-sidebar-${++sidebarSequence}`;
  const content = document.createElement('div'); content.className = 'score-sidebar-content'; element.append(content);
  const tabs = document.createElement('div'); tabs.className = 'score-sidebar-tabs'; tabs.setAttribute('role', 'tablist');
  const projectTab = button('Project'), symbolsTab = button('Symbols'); tabs.append(projectTab, symbolsTab);
  const project = document.createElement('section'); project.id = `${element.id}-project`; project.setAttribute('role', 'tabpanel'); project.className = 'score-project-panel';
  const sourceField = document.createElement('label'), sourceLabel = document.createElement('span'); sourceLabel.dataset.label = 'Score source'; sourceLabel.textContent = t('Score source'); sourceField.append(sourceLabel, options.sourcePicker);
  const parts = document.createElement('div'); parts.className = 'score-project-parts'; project.append(sourceField);
  const views = document.createElement('section'), viewsTitle = document.createElement('h3'), layouts = document.createElement('div');
  viewsTitle.dataset.label = 'Score layouts'; viewsTitle.textContent = t('Score layouts');
  layouts.className = 'score-project-parts'; views.className = 'score-project-layouts'; views.append(viewsTitle, layouts);
  project.insertBefore(views, sourceField);
  if (options.context) project.append(options.context);
  project.append(parts);
  const timing = document.createElement('section'); timing.className = 'score-project-timing'; timing.hidden = true;
  const timingTitle = document.createElement('h3'); timingTitle.dataset.label = 'Project timing'; timingTitle.textContent = t('Project timing');
  const timingEvents = document.createElement('div'); timingEvents.className = 'score-project-parts'; timing.append(timingTitle, timingEvents); project.append(timing);
  let open = false, tab: 'project' | 'symbols' = 'symbols', partsKey = '', timingKey = '', enabled = true, disposed = false;
  const palette = createScoreSymbolPalette({ categories: SCORE_SYMBOL_CATEGORIES, choices: SCORE_SYMBOL_CHOICES,
    preview(value) {
      const choice = value as ScoreSymbolCatalogChoice, preview = createScoreSymbolPreview(choice.xml, choice.focus);
      preview.ready.catch(() => { if (!disposed) preview.element.replaceChildren(); }); return preview;
    },
    onChoose(choice, preview) { if (enabled) options.onChoose(choice as ScoreSymbolCatalogChoice, preview); },
  });
  palette.element.id = `${element.id}-symbols`; palette.element.setAttribute('role', 'tabpanel');
  content.append(tabs, project, palette.element);
  options.button.setAttribute('aria-controls', element.id);
  function button(label: string) { const control = document.createElement('button'); control.type = 'button'; control.className = 'secondary'; control.dataset.label = label; control.textContent = t(label); return control; }
  function show(value: boolean, selected = tab) {
    open = value; tab = selected; element.inert = !open; element.setAttribute('aria-hidden', String(!open)); options.button.setAttribute('aria-expanded', String(open)); options.onOpen(open);
    project.hidden = tab !== 'project'; palette.element.hidden = tab !== 'symbols';
    for (const [control, name, panel] of [[projectTab, 'project', project], [symbolsTab, 'symbols', palette.element]] as const) {
      control.setAttribute('role', 'tab'); control.setAttribute('aria-selected', String(name === tab)); control.tabIndex = name === tab ? 0 : -1;
      control.id = `${panel.id}-tab`; control.setAttribute('aria-controls', panel.id); panel.setAttribute('aria-labelledby', control.id);
    }
  }
  const toggle = () => show(!open);
  options.button.addEventListener('click', toggle);
  projectTab.addEventListener('click', () => show(true, 'project')); symbolsTab.addEventListener('click', () => show(true, 'symbols'));
  tabs.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const next = event.key === 'Home' ? 'project' : event.key === 'End' ? 'symbols' : tab === 'project' ? 'symbols' : 'project';
    show(true, next); (next === 'project' ? projectTab : symbolsTab).focus();
  });
  function update(current: readonly ScorePart[], selected: string | undefined, canEdit: boolean, events: readonly { id: string; label: string }[], selectedSymbol: string | undefined, sourceView: boolean) {
    enabled = canEdit; palette.setEnabled(enabled); sourceField.hidden = options.sourcePicker.hidden;
    palette.setChoices(sourceView ? SOURCE_SYMBOL_CHOICES : SCORE_SYMBOL_CHOICES);
    const key = JSON.stringify(current.map(part => [part.id, part.name]));
    if (partsKey !== key) {
      partsKey = key; parts.replaceChildren(...current.map(part => {
        const control = button(part.name || part.id); delete control.dataset.label; control.dataset.partId = part.id;
        control.addEventListener('click', () => { if (enabled) options.onPart(part.id); }); return control;
      }));
    }
    for (const control of parts.querySelectorAll<HTMLButtonElement>('button')) { control.disabled = !enabled; control.setAttribute('aria-pressed', String(selected === control.dataset.partId)); }
    timing.hidden = !events.length;
    const nextTimingKey = JSON.stringify(events);
    if (timingKey !== nextTimingKey) {
      timingKey = nextTimingKey;
      timingEvents.replaceChildren(...events.map(event => {
        const control = button(event.label); delete control.dataset.label; control.dataset.timingId = event.id;
        control.addEventListener('click', () => { if (enabled) options.onTiming(event.id); }); return control;
      }));
    }
    for (const control of timingEvents.querySelectorAll<HTMLButtonElement>('button')) { control.disabled = !enabled; control.setAttribute('aria-pressed', String(selectedSymbol === control.dataset.timingId)); }
  }
  let layoutKey = '';
  function updateLayouts(saved: readonly ScoreLayoutRead[], active: string | undefined, enabled: boolean) {
    const choices = [{ id: FULL_SCORE_LAYOUT_ID, name: t('Full score') }, ...saved.map(item => item.layout).filter(layout => layout.id !== FULL_SCORE_LAYOUT_ID)];
    const key = JSON.stringify(choices.map(item => [item.id, item.name]));
    if (key !== layoutKey) {
      layoutKey = key;
      const labels = disambiguateScoreLabels(choices.map(item => item.name));
      layouts.replaceChildren(...choices.map((item, i) => {
        const control = button(item.name); delete control.dataset.label; control.textContent = labels[i]!; control.dataset.layoutId = item.id;
        control.addEventListener('click', () => options.onLayout(item.id)); return control;
      }));
    }
    for (const control of layouts.querySelectorAll<HTMLButtonElement>('button')) {
      control.disabled = !enabled; control.setAttribute('aria-pressed', String(control.dataset.layoutId === active));
    }
  }
  function translate() { palette.translate(); tabs.setAttribute('aria-label', t('Score panels')); }
  translate(); show(false);
  return { element, update, updateLayouts, translate, setPending: palette.setSelected, show,
    dispose() { disposed = true; options.button.removeEventListener('click', toggle); palette.dispose(); element.remove(); },
  };
}
