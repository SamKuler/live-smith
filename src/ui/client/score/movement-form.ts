import { measureExcerptChoices } from '../../../score/measure-excerpt.js';
import type { ScoreMovementRequest, ScoreMovementSource, ScoreMovementSourcesReply, ScoreWindowDraft, ScoreWindowSnapshot } from '../../score-state.js';
import { disambiguateScoreLabels, scoreBarChoiceLabels } from './labels.js';

type Sources = ScoreMovementSourcesReply['movementSources'];
function reference(draft: ScoreWindowDraft, source?: Sources[number]): ScoreMovementSource {
  return { draftId: draft.id, expectedRevision: draft.revision, ...(source?.sourceId && { sourceId: source.sourceId }) };
}

export function createMovementForm(options: {
  mode: 'extract' | 'join';
  snapshot: ScoreWindowSnapshot;
  view: { xml: string; writtenIds: readonly string[]; scope: { sourceId?: string; layoutId?: string }; current(): boolean };
  field(label: string, control: HTMLElement): HTMLLabelElement;
  button(label: string): HTMLButtonElement;
  request(method: 'movement_sources', params: ScoreMovementSource): Promise<ScoreMovementSourcesReply>;
  submit(input: ScoreMovementRequest): void;
}) {
  const { draft } = options.snapshot, { view } = options, join = options.mode === 'join';
  const t = (key: string, values?: Record<string, string>) => window.LiveSmithI18n!.t(key, values);
  const element = document.createElement('form'); element.className = 'score-new-form score-movement-form';
  const title = document.createElement('input'); title.name = 'movement-title'; title.maxLength = 240; title.required = true;
  function picker(name: string) {
    const input = document.createElement('select'); input.name = 'movement-' + name; return input;
  }
  const source = picker('source'), first = picker('first'), last = picker('last');
  const from = picker('draft'), second = picker('second');
  const sourceField = options.field(join ? 'First movement' : 'Score source', source), secondField = options.field('Second movement', second);
  sourceField.hidden = secondField.hidden = true;
  element.append(options.field('Title', title), sourceField);
  const draftField = options.field('Append from', from);
  if (join) element.append(draftField, secondField);
  else {
    const range = document.createElement('div'); range.className = 'score-meter';
    range.append(options.field('First measure', first), options.field('Last measure', last)); element.append(range);
  }
  const status = document.createElement('output');
  const actions = document.createElement('div'); actions.className = 'score-form-actions';
  const submit = options.button('Create score'); submit.type = 'submit'; submit.className = 'primary';
  actions.append(submit); element.append(status, actions);

  let sources: Sources = [], appended: Sources = [], choices: ScoreWindowDraft[] = [];
  let drafts: ScoreWindowDraft[] | undefined;
  let busy = false, readId = 0;
  const selectedDraft = () => choices[from.selectedIndex];
  function update(snapshot: ScoreWindowSnapshot, inactive: boolean) {
    if (!view.current() || snapshot.draft.id !== draft.id || snapshot.draft.revision !== draft.revision) return false;
    if (join && drafts !== snapshot.drafts) {
      drafts = snapshot.drafts;
      const selected = selectedDraft();
      choices = drafts.filter(item => item.id !== draft.id);
      if ((snapshot.workspace.sources?.length ?? 0) > 1) choices.unshift(draft);
      if (!choices.length || selected && !choices.some(item => item.id === selected.id && item.revision === selected.revision)) return false;
      draftField.hidden = choices.length === 1 && choices[0] === draft;
      const titles = labels(choices);
      from.replaceChildren(...choices.map((item, i) => new Option(titles[i], item.id)));
      if (selected) from.value = selected.id;
    }
    busy = inactive; sync(); return true;
  }
  function command(): ScoreMovementRequest | undefined {
    const selected = sources[source.selectedIndex], name = title.value.trim();
    if (busy || !name || !selected?.bars.length) return;
    const base = { ...reference(draft, selected), title: name };
    if (!join) {
      if (first.selectedIndex < 0 || first.selectedIndex > last.selectedIndex) return;
      return { ...base, first: first.selectedIndex, last: last.selectedIndex };
    }
    const next = selectedDraft(), other = appended[second.selectedIndex];
    if (next && other?.bars.length && other !== selected) return { ...base, append: reference(next, other) };
  }
  function sync() {
    title.disabled = busy;
    from.disabled = busy || !sources.length;
    for (const control of [source, first, last, second]) control.disabled = busy || !control.options.length;
    submit.disabled = !command();
  }
  function labels(items: { title: string }[]) {
    return disambiguateScoreLabels(items.map(item => item.title.trim() || t('Untitled score')));
  }
  function barLabels(bars: string[]) {
    return scoreBarChoiceLabels(bars.map((n, i) => n || t('Bar in score order {number}', { number: String(i + 1) })), i => i + 1);
  }
  function range() {
    const selected = sources[source.selectedIndex], bars = selected?.bars ?? [];
    const labels = barLabels(bars);
    for (const control of [first, last]) control.replaceChildren(...labels.map((label, i) => new Option(label, String(i))));
    last.selectedIndex = bars.length - 1;
    if (selected?.sourceId === view.scope.sourceId && view.writtenIds.length) {
      const selection = measureExcerptChoices(view.xml, view.writtenIds);
      if (selection.bars.length === bars.length) {
        first.selectedIndex = selection.range.first; last.selectedIndex = selection.range.last;
      }
    }
  }
  function setSecond(items: Sources) {
    const chosen = appended[second.selectedIndex], selected = sources[source.selectedIndex];
    appended = items;
    const names = labels(items);
    second.replaceChildren(...items.map((item, i) => {
      const option = new Option(names[i], item.sourceId ?? '');
      option.disabled = item === selected; return option;
    }));
    secondField.hidden = !items[0]?.sourceId;
    second.selectedIndex = chosen && chosen !== selected && items.includes(chosen)
      ? items.indexOf(chosen) : items.findIndex(item => item !== selected);
    sync();
  }
  function loading() {
    status.hidden = false; status.dataset.text = 'Loading…'; status.textContent = t('Loading…');
    sync();
  }
  function error(reason: unknown) {
    delete status.dataset.text;
    status.textContent = reason instanceof Error ? reason.message : t('The score could not be updated. Try again.');
    status.hidden = false;
  }
  async function read(target: ScoreWindowDraft, receive: (items: Sources) => void) {
    const id = ++readId; loading();
    try {
      const result = await options.request('movement_sources', reference(target));
      if (!element.isConnected || id !== readId) return;
      status.hidden = true; receive(result.movementSources);
    } catch (reason) {
      if (!element.isConnected || id !== readId) return;
      error(reason);
    }
  }
  function loadSecond() {
    const next = selectedDraft();
    ++readId; status.hidden = true;
    if (next === draft) setSecond(sources);
    else {
      setSecond([]);
      if (next) void read(next, setSecond);
    }
  }
  function open() {
    update(options.snapshot, false);
    title.focus();
    void read(draft, items => {
      sources = items;
      const names = labels(items);
      source.replaceChildren(...items.map((item, i) => new Option(names[i], item.sourceId ?? '')));
      sourceField.hidden = !items[0]?.sourceId;
      if (view.scope.sourceId) source.value = view.scope.sourceId;
      if (join) loadSecond();
      else { range(); sync(); }
    });
  }
  function translate() {
    function rename(control: HTMLSelectElement, text: readonly string[]) {
      text.forEach((name, i) => { control.options[i]!.textContent = name; });
    }
    rename(source, labels(sources));
    if (join) { rename(from, labels(choices)); rename(second, labels(appended)); }
    else {
      const names = barLabels(sources[source.selectedIndex]?.bars ?? []);
      rename(first, names); rename(last, names);
    }
  }
  source.addEventListener('change', () => {
    if (!join) range();
    else if (selectedDraft() === draft) setSecond(sources);
  });
  from.addEventListener('change', loadSecond);
  title.addEventListener('input', sync); element.addEventListener('change', sync);
  element.addEventListener('submit', event => {
    event.preventDefault();
    const input = command();
    if (input && element.isConnected && view.current() && element.reportValidity()) options.submit(input);
  });
  return { element, open, translate, update, error };
}
