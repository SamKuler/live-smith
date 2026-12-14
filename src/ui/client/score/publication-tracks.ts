import type { ScorePublicationTrackForm, ScorePublishTracks, ScoreTrackFormMethod, ScoreTrackFormReply, ScoreTrackRetry } from '../../score-state.js';
import type { UiMessage } from '../../../i18n/ui-message.js';
import { createScoreIconButton } from './icon-button.js';

export function createPublicationRefreshButton(label: string) {
  const refresh = createScoreIconButton(label, 'M20 8a8 8 0 1 0 0 8M20 3v5h-5');
  refresh.dataset.iconLabel = label;
  return refresh;
}

export function rememberPublicationTrack(keys: Map<string, string>, partId: string, choices: ScorePublishTracks['choices'], token: string) {
  const choice = choices.find(item => item.token === token);
  if (choice) keys.set(partId, choice.trackKey ?? choice.token);
}

export function manualPublicationTrack(keys: Map<string, string>, partId: string, choices: ScorePublishTracks['choices']) {
  const key = keys.get(partId);
  if (key === undefined) return;
  // An unavailable manual assignment stays blank until the user chooses again.
  return choices.find(choice => (choice.trackKey ?? choice.token) === key)?.token ?? '';
}

export function createPublicationTrackPicker(ui: {
  t(label: string): string; format(message: UiMessage): string;
  field(label: string, control: HTMLElement): HTMLLabelElement;
  request(method: ScoreTrackFormMethod, params: ScorePublicationTrackForm & { token?: string }): Promise<ScoreTrackFormReply>;
  changed(keepLanes?: boolean): void; report(error: unknown): void;
}) {
  const element = document.createElement('div'); element.className = 'score-publication-tracks'; element.hidden = true;
  const select = document.createElement('select'); select.name = 'publish-track'; select.required = true;
  const line = document.createElement('div'); line.className = 'score-instrument-picker';
  const refresh = createPublicationRefreshButton('Refresh MIDI tracks');
  const status = document.createElement('small'); status.setAttribute('role', 'status');
  const remember = document.createElement('input'); remember.type = 'checkbox'; remember.name = 'remember-publish-track';
  line.append(ui.field('MIDI track', select), refresh);
  element.append(line, ui.field('Default track for this part', remember), status);

  let current: { form: ScorePublicationTrackForm; trackKeys: Map<string, string>; valid(): boolean } | undefined;
  let reply: ScorePublishTracks | undefined, pending: Promise<ScoreTrackFormReply> | undefined;
  function render(selected = select.value) {
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.disabled = true;
    placeholder.textContent = ui.t(pending && !reply ? 'Loading MIDI tracks…' : reply && !reply.choices.length ? 'No MIDI tracks' : 'Choose a current MIDI track.');
    select.replaceChildren(placeholder, ...(reply?.choices ?? []).map(choice => {
      const option = document.createElement('option'); option.value = choice.token;
      option.textContent = ui.format({ source: 'Track {number} {name}', values: { number: choice.trackIndex + 1, name: choice.trackName } }).trim();
      return option;
    }));
    select.value = reply?.choices.some(c => c.token === selected) ? selected : '';
    renderPreference();
  }
  function renderPreference() {
    const saved = reply?.saved;
    const matches = !!select.value && saved?.choiceToken === select.value;
    if (!pending || !reply) remember.checked = matches || (!!saved && !select.value);
    status.hidden = !saved || matches;
    status.textContent = saved && !matches ? ui.format({
      source: saved.choiceToken ? 'Default track: {name}' : 'Unavailable default track: {name}',
      values: { name: [...select.options].find(option => option.value === saved.choiceToken)?.textContent ?? saved.trackLabel },
    }) : '';
  }
  async function read(target: NonNullable<typeof current>, action: 'read' | 'save' | 'clear') {
    if (!target.valid() || current !== target) return;
    const selected = select.value, token = action === 'save' ? selected : reply?.saved?.clearToken;
    if (action !== 'read' && !token) return;
    if (action === 'read') reply = undefined;
    const work = ui.request(action === 'read' ? 'live_publish_tracks' : 'live_publish_binding',
      { ...target.form, ...(action === 'read' ? {} : { token: token! }) });
    pending = work;
    if (action === 'read') render();
    ui.changed(action !== 'read');
    try {
      const result = await work;
      if (pending !== work || current !== target || !target.valid()) return;
      if (result.draftId !== target.form.draftId || result.expectedRevision !== target.form.expectedRevision || !result.publicationTracks)
        throw Error(ui.t('The score changed. Review its current changes.'));
      reply = result.publicationTracks;
      if (action === 'read') {
        const manual = manualPublicationTrack(target.trackKeys, target.form.partId, reply.choices);
        render(manual ?? (reply.saved ? reply.saved.choiceToken : reply.suggestedToken) ?? '');
      } else {
        target.trackKeys.delete(target.form.partId);
        render(action === 'clear' ? selected : reply.saved?.choiceToken ?? '');
      }
      if (action === 'save' && !select.value) throw Error(ui.t('Choose a current MIDI track.'));
    } catch (error) {
      if (pending === work && current === target && target.valid()) throw error;
    } finally {
      if (pending === work) { pending = undefined; render(); ui.changed(action !== 'read' && !!select.value); }
    }
  }
  refresh.addEventListener('click', () => { if (current) void read(current, 'read').catch(ui.report); });
  remember.addEventListener('change', () => {
    if (current && !remember.disabled) void read(current, remember.checked ? 'save' : 'clear').catch(ui.report);
  });
  select.addEventListener('change', () => {
    if (current && reply) rememberPublicationTrack(current.trackKeys, current.form.partId, reply.choices, select.value);
    renderPreference();
    ui.changed();
  });
  return {
    element, render,
    selection() { return !pending && current?.valid() ? select.value : ''; },
    reset() { current = reply = pending = undefined; render(); },
    load(form: ScorePublicationTrackForm, trackKeys: Map<string, string>, valid: () => boolean) {
      current = { form, trackKeys, valid };
      void read(current, 'read').catch(ui.report);
    },
    update(active: boolean, busy: boolean) {
      element.hidden = !active;
      const disabled = !active || busy || !!pending;
      select.disabled = disabled || !reply?.choices.length;
      refresh.disabled = disabled || !current;
      remember.disabled = disabled || (!select.value && !reply?.saved);
      return !select.disabled && !!select.value;
    },
    afterFailedPreparation(token: string, retry?: ScoreTrackRetry) {
      if (!current?.valid() || select.value !== token) return;
      reply = retry?.tracks; render(retry?.selectedToken ?? ''); ui.changed();
    },
  };
}
