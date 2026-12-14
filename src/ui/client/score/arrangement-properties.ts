import { rational } from '../../../score/rhythm-time.js';
import type { ScoreArrangementEdit } from '../../../score/types.js';
import type { ScoreWorkspaceState } from '../../../score/workspace-state.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { closeScoreIcon, removeScoreRowIcon } from './icon-button.js';

function sameBeat(input: string, saved?: string) {
  if (saved === undefined) return input === '';
  try { return rational(input).equals(saved); }
  catch { return false; } // Submit the original text for the host's validation and feedback.
}

export function createArrangementProperties(options: {
  t(text: string, values?: Record<string, string>): string;
  button(label: string): HTMLButtonElement;
  iconButton(label: string, path: string): HTMLButtonElement;
  field(label: string, input: HTMLElement): HTMLLabelElement;
  project(): ScoreWorkspaceState;
  submit(edit: ScoreArrangementEdit): void;
  close(): void;
}) {
  const { t, button, iconButton, field, project, submit } = options;
  const element = document.createElement('div');
  element.className = 'score-note-properties score-arrangement'; element.hidden = true;
  function beat(name: string, caption: string, form: HTMLFormElement, required = true) {
    const input = document.createElement('input');
    input.name = name; input.required = required;
    form.append(field(caption, input));
    return input;
  }
  function action(form: HTMLFormElement, label: string) {
    const apply = button(label); apply.type = 'submit'; form.append(apply); return apply;
  }
  const placement = document.createElement('div'); placement.className = 'score-arrangement-placement';
  const picker = document.createElement('div'); picker.className = 'score-arrangement-picker';
  const occurrence = document.createElement('select'); occurrence.name = 'score-occurrence';
  const remove = iconButton('Remove occurrence', removeScoreRowIcon);
  picker.append(field('Occurrence', occurrence), remove);

  const position = document.createElement('form');
  const at = beat('occurrence-start', 'Project start beat', position);
  const move = action(position, 'Move occurrence'), place = action(position, 'Place another occurrence');
  const separate = document.createElement('input'); separate.type = 'checkbox'; separate.name = 'separate-occurrence-staff';
  const separateField = field('Place on a separate staff', separate);
  position.append(separateField);

  const source = document.createElement('details'); source.className = 'score-arrangement-window';
  const summary = document.createElement('summary'), playback = document.createElement('output');
  const windowForm = document.createElement('form');
  const sourceStart = beat('occurrence-source-start', 'Source start beat', windowForm, false);
  const sourceEnd = beat('occurrence-source-end', 'Source end beat', windowForm, false);
  const applyWindow = action(windowForm, 'Apply source window'), clearWindow = button('Use full source');
  windowForm.append(clearWindow, playback);
  source.append(summary, windowForm);
  placement.append(picker, position, source);

  const projectEdits = document.createElement('div'); projectEdits.className = 'score-arrangement-project';
  const split = document.createElement('form');
  const splitAt = beat('occurrence-split-at', 'Split at beat', split);
  action(split, 'Split occurrence');
  const join = button('Join with next'); join.classList.add('action-tooltip'); split.append(join);

  const copy = document.createElement('form');
  const scope = document.createElement('span'); scope.dataset.label = 'All staves'; scope.textContent = t('All staves');
  copy.append(scope);
  const start = beat('project-range-start', 'Range start beat', copy);
  const end = beat('project-range-end', 'Range end beat', copy);
  const destination = beat('project-range-at', 'Copy to beat', copy);
  action(copy, 'Copy linked range');
  projectEdits.append(split, copy);
  const close = iconButton('Close', closeScoreIcon);
  element.append(placement, projectEdits, close);

  const controls = element.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button');
  const selected = () => project().occurrences?.find(item => item.id === occurrence.value);
  function setBusy(busy: boolean) {
    for (const control of controls) if (control !== close) control.disabled = busy;
    remove.disabled ||= (project().occurrences?.length ?? 0) < 2;
    join.disabled ||= !selected()?.joinNext;
  }
  function describe() {
    const item = selected();
    summary.textContent = item?.sourceStart !== undefined && item.sourceEnd !== undefined
      ? t('Source range · {start}–{end}', { start: item.sourceStart, end: item.sourceEnd }) : t('Source range');
    playback.hidden = !item?.playLength;
    playback.textContent = item?.playLength ? item.repeatFrom
      ? t('Loop from {start} · {length} project beats', { start: item.repeatFrom, length: item.playLength })
      : t('Duration · {length} project beats', { length: item.playLength }) : '';
    const neighbour = item?.joinNext && [...occurrence.options].find(option => option.value === item.joinNext);
    join.dataset.tooltip = neighbour ? neighbour.text : '';
    join.title = neighbour ? '' : t('Choose adjacent, continuous windows of the same source on one staff.');
    position.setAttribute('aria-label', t('Occurrence'));
    windowForm.setAttribute('aria-label', t('Source range'));
    split.setAttribute('aria-label', t('Split occurrence'));
    copy.setAttribute('aria-label', t('All staves'));
  }
  function choose() {
    const item = selected();
    at.value = item?.at ?? '0';
    sourceStart.value = item?.sourceStart ?? ''; sourceEnd.value = item?.sourceEnd ?? '';
    source.open = false; separate.checked = false; splitAt.value = '';
    move.hidden = remove.hidden = separateField.hidden = applyWindow.hidden = split.hidden = !item;
    clearWindow.hidden = item?.sourceStart === undefined;
    join.disabled = !item?.joinNext;
    describe();
  }
  function populate() {
    const { sources, occurrences } = project();
    const previous = occurrence.value;
    occurrence.replaceChildren();
    for (const [i, source] of (sources ?? []).entries()) {
      const items = occurrences?.filter(item => item.sourceId === source.id) ?? [];
      const title = source.title || t('Untitled score');
      for (const [index, item] of items.entries()) {
        const number = items.length > 1 ? (i + 1) + '.' + (index + 1) : String(i + 1);
        const caption = t('Beat {beat} · {source}', { source: number + ' · ' + title, beat: item.at });
        occurrence.add(new Option(caption, item.id, false, previous === item.id));
      }
      if (!items.length) {
        const id = 'source:' + source.id;
        occurrence.add(new Option(title, id, false, previous === id));
      }
    }
  }
  occurrence.addEventListener('change', choose);
  position.addEventListener('submit', event => {
    event.preventDefault();
    const item = selected(), target = at.value.trim();
    if (item && event.submitter !== place) {
      submit({ type: 'move-occurrence', occurrenceId: item.id, at: target });
      return;
    }
    const left = sourceStart.value.trim(), right = sourceEnd.value.trim();
    const bounds = item && sameBeat(left, item.sourceStart) && sameBeat(right, item.sourceEnd)
      ? { repeatOf: item.id }
      : { ...(left && { sourceStart: left }), ...(right && { sourceEnd: right }) };
    submit({ type: 'place-occurrence', sourceId: item?.sourceId ?? occurrence.value.slice('source:'.length), at: target, ...bounds,
      ...(item && !separate.checked ? { laneId: item.laneId ?? item.id } : {}) });
  });
  remove.addEventListener('click', () => {
    const item = selected();
    if (item) submit({ type: 'remove-occurrence', occurrenceId: item.id });
  });
  windowForm.addEventListener('submit', event => {
    event.preventDefault();
    const item = selected();
    if (item) submit({ type: 'set-occurrence-window', occurrenceId: item.id,
      sourceStart: sourceStart.value.trim() || null, sourceEnd: sourceEnd.value.trim() || null });
  });
  clearWindow.addEventListener('click', () => {
    const item = selected();
    if (item) submit({ type: 'set-occurrence-window', occurrenceId: item.id, sourceStart: null, sourceEnd: null });
  });
  split.addEventListener('submit', event => {
    event.preventDefault();
    const item = selected();
    if (item) submit({ type: 'split-occurrence', occurrenceId: item.id, at: splitAt.value.trim() });
  });
  join.addEventListener('click', () => {
    const item = selected();
    if (item?.joinNext) submit({ type: 'join-occurrences', firstId: item.id, secondId: item.joinNext });
  });
  copy.addEventListener('submit', event => {
    event.preventDefault();
    submit({ type: 'copy-project-range', start: start.value.trim(), end: end.value.trim(), at: destination.value.trim() });
  });
  close.addEventListener('click', options.close);
  element.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !isImeKeyboardEvent(event)) { event.preventDefault(); event.stopPropagation(); options.close(); }
  });
  return {
    element, setBusy, focus: () => occurrence.focus(),
    open(fullScore: boolean) {
      projectEdits.hidden = !fullScore;
      start.value = '0'; end.value = destination.value = '';
      populate(); choose(); element.hidden = false;
    },
    translate() { if (!element.hidden) { populate(); describe(); } },
  };
}
