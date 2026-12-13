import type { ScorePublicationTrackForm, ScorePublishLaneChoice, ScoreLaneFormReply, ScoreTrackRetry } from '../../score-state.js';
import type { UiMessage } from '../../../i18n/ui-message.js';
import { createScoreIconButton } from './icon-button.js';

export function createPublicationLanePicker(ui: {
  t(label: string): string; format(message: UiMessage): string;
  field(label: string, control: HTMLElement): HTMLLabelElement;
  request(method: 'live_publish_lanes', params: ScorePublicationTrackForm & {token: string}): Promise<ScoreLaneFormReply>;
  changed(): void; report(error: unknown): void;
}) {
  const element = document.createElement('div'); element.className = 'score-instrument-picker'; element.hidden = true;
  const select = document.createElement('select'); select.name = 'publish-lane'; select.required = true;
  const refresh = createScoreIconButton('', 'M20 8a8 8 0 1 0 0 8M20 3v5h-5');
  element.append(ui.field('Take Lane', select), refresh);
  let current: {form: ScorePublicationTrackForm; token: string; valid(): boolean} | undefined;
  let choices: ScorePublishLaneChoice[] | undefined, pending: Promise<ScoreLaneFormReply> | undefined;
  function render(selected = select.value) {
    refresh.dataset.tooltip = ui.t('Refresh Take Lanes'); refresh.setAttribute('aria-label', refresh.dataset.tooltip);
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.disabled = true;
    placeholder.textContent = ui.t(pending ? 'Loading Take Lanes…' : choices && !choices.length ? 'No Take Lanes on this track' : 'Choose a current Take Lane.');
    select.replaceChildren(placeholder, ...(choices ?? []).map(choice => {
      const option = document.createElement('option'); option.value = choice.token;
      option.textContent = ui.format({source: 'Take Lane {number} {name}', values: {number: choice.takeLaneIndex + 1, name: choice.laneName}}).trim();
      return option;
    }));
    select.value = choices?.some(choice => choice.token === selected) ? selected : '';
  }
  async function read(target: NonNullable<typeof current>) {
    choices = undefined;
    const work = ui.request('live_publish_lanes', {...target.form, token: target.token});
    pending = work; render(); ui.changed();
    try {
      const result = await work;
      if (current !== target || pending !== work || !target.valid()) return;
      if (result.draftId !== target.form.draftId || result.expectedRevision !== target.form.expectedRevision || !Array.isArray(result.publicationLanes))
        throw Error(ui.t('The score changed. Review its current changes.'));
      choices = result.publicationLanes;
    } catch (error) {
      if (current === target && pending === work && target.valid()) ui.report(error);
    } finally {
      if (pending === work) {pending = undefined; render(); ui.changed();}
    }
  }
  refresh.addEventListener('click', () => {if (current?.valid() && !refresh.disabled) void read(current);});
  select.addEventListener('change', ui.changed);
  return {
    element, render,
    get trackToken() {return current?.token;},
    reset() {current = choices = pending = undefined; select.value = ''; render();},
    retry(result: ScoreTrackRetry) {
      if (!current?.valid() || !result.lane) return;
      current.token = result.selectedToken;
      choices = result.lane.choices;
      render(result.lane.selectedToken);
    },
    load(form: ScorePublicationTrackForm, token: string, valid: () => boolean) {
      current = {form, token, valid}; void read(current);
    },
    update(active: boolean, busy: boolean) {
      element.hidden = !active;
      select.disabled = !active || busy || !!pending || !current?.valid() || !choices?.length;
      refresh.disabled = !active || busy || !!pending || !current?.valid();
      return !select.disabled && !!select.value;
    },
    selection() {return !pending && current?.valid() ? select.value : '';},
  };
}
