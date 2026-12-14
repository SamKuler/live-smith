import type { ScorePublishMappedTracks, ScoreMappedTrackForm, ScoreMappedTrackReply, ScoreMappedTrackRetry } from '../../score-state.js';
import type { UiMessage } from '../../../i18n/ui-message.js';
import { disambiguateScoreLabels } from './labels.js';
import { createPublicationRefreshButton, manualPublicationTrack, rememberPublicationTrack } from './publication-tracks.js';

type Part = { id: string; name: string };
type Row = { label: string; check: HTMLInputElement; track: HTMLSelectElement };
export type PublicationMappingMemory = { trackKeys: Map<string, string>; checked?: Set<string>; sceneName?: string };

function mappingDefaults(parts: Part[], { choices, saved }: ScorePublishMappedTracks, trackKeys: Map<string, string>) {
  const defaults = new Map<string, string>();
  const bound = new Map(saved.map(binding => [binding.partId, binding.choiceToken]));
  const reserved = new Set(bound.values());
  for (const [id, token] of bound) {
    if (token && saved.filter(item => item.choiceToken === token).length === 1) defaults.set(id, token);
  }
  const unbound = parts.filter(part => !bound.has(part.id));
  for (const part of unbound) {
    const name = part.name.trim();
    if (!name || unbound.some(other => other !== part && other.name.trim() === name)) continue;
    const matches = choices.filter(choice => choice.trackName.trim() === name);
    if (matches.length === 1 && !reserved.has(matches[0]!.token)) defaults.set(part.id, matches[0]!.token);
  }
  for (const { id } of parts) {
    const manual = manualPublicationTrack(trackKeys, id, choices);
    if (manual !== undefined) defaults.set(id, manual);
  }
  return defaults;
}

export function createPublicationMappingPicker(ui: {
  t(label: string): string; format(message: UiMessage): string;
  field(label: string, control: HTMLElement): HTMLLabelElement;
  request(method: 'live_publish_mapped_tracks', params: ScoreMappedTrackForm): Promise<ScoreMappedTrackReply>;
  changed(): void; report(error: unknown): void;
}) {
  const element = document.createElement('div'); element.className = 'score-publication-mapping'; element.hidden = true;
  const title = document.createElement('input'); title.name = 'publish-scene-name'; title.required = true; title.maxLength = 120;
  const parts = document.createElement('fieldset'), legend = document.createElement('legend');
  const caption = document.createElement('span'); caption.dataset.text = 'Visible parts';
  const refresh = createPublicationRefreshButton('Refresh MIDI tracks');
  const conflict = document.createElement('small'); conflict.setAttribute('role', 'status');
  conflict.id = 'score-publish-track-conflict';
  conflict.dataset.text = 'Choose a different MIDI track for each part.';
  legend.append(caption, refresh); parts.append(legend);
  const sceneName = ui.field('Scene name', title);
  element.append(sceneName, parts, conflict);
  let rows: Row[] = [];
  let current: { form: ScoreMappedTrackForm; parts: Part[]; memory: PublicationMappingMemory; valid(): boolean } | undefined;
  let reply: ScorePublishMappedTracks | undefined, pending: Promise<ScoreMappedTrackReply> | undefined;

  function render(defaults?: Map<string, string>) {
    caption.textContent = ui.t(caption.dataset.text!); conflict.textContent = ui.t(conflict.dataset.text!);
    const prompt = ui.t(pending ? 'Loading MIDI tracks…' : reply && !reply.choices.length ? 'No MIDI tracks' : 'Choose a current MIDI track.');
    const choices = (reply?.choices ?? []).map(choice => ({
      token: choice.token,
      label: ui.format({ source: 'Track {number} {name}', values: { number: choice.trackIndex + 1, name: choice.trackName } }).trim(),
    }));
    for (const { label, check, track } of rows) {
      track.setAttribute('aria-label', ui.format({ source: 'MIDI track for {part}', values: { part: label } }));
      const selected = reply ? defaults?.get(check.value) ?? track.value : '';
      const placeholder = new Option(prompt, ''); placeholder.disabled = true;
      track.replaceChildren(placeholder, ...choices.map(choice => new Option(choice.label, choice.token)));
      track.value = selected;
    }
  }
  async function read() {
    const target = current;
    if (!target?.valid()) return;
    const work = ui.request('live_publish_mapped_tracks', target.form);
    pending = work; reply = undefined; render(); ui.changed();
    try {
      const result = await work;
      if (pending !== work || !target.valid()) return;
      if (result.draftId !== target.form.draftId || result.expectedRevision !== target.form.expectedRevision || !result.mappedTracks)
        throw Error(ui.t('The score changed. Review its current changes.'));
      reply = result.mappedTracks;
    } catch (error) {
      if (pending === work && target.valid()) ui.report(error);
    } finally {
      if (pending === work) {
        pending = undefined;
        render(reply && mappingDefaults(target.parts, reply, target.memory.trackKeys)); ui.changed();
      }
    }
  }
  function selection() {
    const selected = rows.filter(row => row.check.checked);
    const trackTokens = selected.map(row => row.track.value), name = title.value.trim();
    const assigned = new Set<string>(), duplicates = new Set<string>();
    for (const token of trackTokens) {
      if (!token) continue;
      if (assigned.has(token)) duplicates.add(token);
      assigned.add(token);
    }
    conflict.hidden = !duplicates.size;
    for (const { check, track } of rows) {
      if (check.checked && duplicates.has(track.value)) {
        track.setAttribute('aria-invalid', 'true');
        track.setAttribute('aria-describedby', conflict.id);
      } else {
        track.removeAttribute('aria-invalid');
        track.removeAttribute('aria-describedby');
      }
    }
    if (!current?.valid() || !reply || !sceneName.hidden && (!name || name.length > title.maxLength) ||
        !selected.length || assigned.size !== selected.length) return;
    const partIds = selected.map(row => row.check.value);
    return sceneName.hidden
      ? { partIds, destination: { kind: 'arrangement-tracks' as const, trackTokens } }
      : { partIds, destination: { kind: 'new-scene' as const, name, trackTokens } };
  }
  refresh.addEventListener('click', () => { void read(); });
  title.addEventListener('input', ui.changed); parts.addEventListener('change', ui.changed);
  return {
    element, render, selection, refresh: read,
    retry({ replacements }: ScoreMappedTrackRetry) {
      if (!reply) return;
      const selected = new Map(rows.map(({ check, track }) => [check.value, replacements[track.value] ?? '']));
      for (const choice of reply.choices) choice.token = replacements[choice.token]!;
      render(selected); ui.changed();
    },
    get hasParts() { return rows.length > 0; },
    reset() {
      if (current) {
        current.memory.checked = new Set(rows.filter(row => row.check.checked).map(row => row.check.value));
        current.memory.sceneName = title.value;
      }
      current = reply = pending = undefined; rows = []; parts.replaceChildren(legend);
    },
    load(view: Omit<ScoreMappedTrackForm, 'partIds'>, eligible: Part[], memory: PublicationMappingMemory, valid: () => boolean, scoreTitle: string) {
      if (!eligible.length) return;
      let name = '';
      for (const character of memory.sceneName ?? scoreTitle) {
        if (name.length + character.length > title.maxLength) break;
        name += character;
      }
      title.value = name;
      const labels = disambiguateScoreLabels(eligible.map(part => part.name.trim() || part.id));
      rows = eligible.map((part, i) => {
        const row = document.createElement('div'), label = document.createElement('label');
        const check = document.createElement('input'); check.type = 'checkbox'; check.name = 'publish-mapped-part';
        check.value = part.id; check.checked = memory.checked?.has(part.id) ?? true; label.append(check, labels[i]!);
        const track = document.createElement('select'); track.name = 'publish-mapped-track'; track.required = true;
        track.dataset.partId = part.id; row.append(label, track); parts.append(row);
        track.addEventListener('change', () => {
          if (reply) rememberPublicationTrack(memory.trackKeys, part.id, reply.choices, track.value);
        });
        return { label: labels[i]!, check, track };
      });
      current = { form: { ...view, partIds: eligible.map(part => part.id) }, parts: eligible, memory, valid };
      void read();
    },
    update(active: boolean, busy: boolean, scene: boolean) {
      element.hidden = !active || !rows.length;
      sceneName.hidden = !scene;
      parts.disabled = element.hidden || busy;
      title.disabled = sceneName.hidden || parts.disabled;
      refresh.disabled = parts.disabled || !!pending;
      for (const { check, track } of rows) track.disabled = !check.checked || !reply?.choices.length;
      return !!selection();
    },
  };
}
