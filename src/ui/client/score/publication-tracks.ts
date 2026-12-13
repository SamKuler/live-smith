import type { ScorePublicationTrackForm, ScorePublishTracks, ScoreTrackFormMethod, ScoreTrackFormReply, ScoreTrackRetry } from '../../score-state.js';
import type { UiMessage } from '../../../i18n/ui-message.js';
import { createScoreIconButton, removeScoreRowIcon } from './icon-button.js';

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
  changed(): void; report(error: unknown): void;
}) {
  const element = document.createElement('div'); element.className = 'score-publication-tracks'; element.hidden = true;
  const select = document.createElement('select'); select.name = 'publish-track'; select.required = true;
  const line = document.createElement('div'); line.className = 'score-instrument-picker';
  const refresh = createScoreIconButton('', 'M20 8a8 8 0 1 0 0 8M20 3v5h-5');
  const save = createScoreIconButton('', 'M6 3h12v18l-6-4-6 4z'), clear = createScoreIconButton('', removeScoreRowIcon);
  const status = document.createElement('small'); status.setAttribute('role', 'status');
  const remember = document.createElement('input'); remember.type = 'checkbox'; remember.name = 'remember-publish-track';
  line.append(ui.field('MIDI track', select), refresh, save, clear);
  element.append(line, status, ui.field('Remember this part’s track', remember));

  let current: { form: ScorePublicationTrackForm; trackKeys: Map<string, string>; valid(): boolean } | undefined;
  let reply: ScorePublishTracks | undefined, pending: Promise<ScoreTrackFormReply> | undefined;
  function render(selected = select.value) {
    for (const [button, label] of [[refresh, 'Refresh MIDI tracks'], [save, 'Set as default track'], [clear, 'Clear default track']] as const) {
      button.dataset.tooltip = ui.t(label); button.setAttribute('aria-label', button.dataset.tooltip);
    }
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.disabled = true;
    placeholder.textContent = ui.t(pending && !reply ? 'Loading MIDI tracks…' : reply && !reply.choices.length ? 'No MIDI tracks' : 'Choose a current MIDI track.');
    select.replaceChildren(placeholder, ...(reply?.choices ?? []).map(choice => {
      const option = document.createElement('option'); option.value = choice.token;
      option.textContent = ui.format({ source: 'Track {number} {name}', values: { number: choice.trackIndex + 1, name: choice.trackName } }).trim();
      return option;
    }));
    select.value = reply?.choices.some(c => c.token === selected) ? selected : '';
    const saved = reply?.saved;
    status.hidden = !saved; status.textContent = saved ? ui.format({
      source: saved.choiceToken ? 'Default track: {name}' : 'Previous track: {name}. Choose a MIDI track.',
      values: { name: saved.choiceToken ? reply?.choices.find(c => c.token === saved.choiceToken)?.trackName ?? saved.trackLabel : saved.trackLabel },
    }) : '';
    clear.hidden = !saved;
  }
  async function read(target: NonNullable<typeof current>, action: 'read' | 'save' | 'clear') {
    if (!target.valid() || current !== target) return;
    const selected = select.value, token = action === 'save' ? selected : reply?.saved?.clearToken;
    if (action !== 'read' && !token) return;
    if (action === 'read') { reply = undefined; remember.checked = false; }
    const work = ui.request(action === 'read' ? 'live_publish_tracks' : 'live_publish_binding',
      { ...target.form, ...(action === 'read' ? {} : { token: token! }) });
    pending = work; render(selected); ui.changed();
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
      return select.value;
    } catch (error) {
      if (pending === work && current === target && target.valid()) throw error;
    } finally {
      if (pending === work) { pending = undefined; render(); ui.changed(); }
    }
  }
  for (const [button, action] of [[refresh, 'read'], [save, 'save'], [clear, 'clear']] as const)
    button.addEventListener('click', () => { if (current && !button.disabled) void read(current, action).catch(ui.report); });
  select.addEventListener('change', () => {
    if (current && reply) rememberPublicationTrack(current.trackKeys, current.form.partId, reply.choices, select.value);
    ui.changed();
  });
  return {
    element, render,
    selection() { return !pending && current?.valid() ? select.value : ''; },
    reset() { current = reply = pending = undefined; select.value = ''; remember.checked = false; },
    load(form: ScorePublicationTrackForm, trackKeys: Map<string, string>, valid: () => boolean) {
      current = { form, trackKeys, valid };
      void read(current, 'read').catch(ui.report);
    },
    update(active: boolean, busy: boolean) {
      element.hidden = !active;
      const disabled = !active || busy || !!pending;
      select.disabled = disabled || !reply?.choices.length;
      refresh.disabled = disabled || !current;
      clear.disabled = disabled || !reply?.saved;
      save.disabled = disabled || !select.value || select.value === reply?.saved?.choiceToken;
      remember.disabled = disabled || !select.value;
      return !select.disabled && !!select.value;
    },
    afterFailedPreparation(token: string, retry?: ScoreTrackRetry) {
      if (!current?.valid() || select.value !== token) return;
      reply = retry?.tracks; render(retry?.selectedToken ?? ''); ui.changed();
    },
    async submission() {
      if (!current || !current.valid() || !select.value) return;
      return remember.checked ? read(current, 'save') : select.value;
    },
  };
}
