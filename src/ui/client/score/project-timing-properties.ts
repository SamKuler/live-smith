import Fraction from 'fraction.js';
import type { DirectionPosition } from '../../../score/annotation-types.js';
import type { ProjectMeterEvent, ProjectTempoEvent, ScoreIndex, ScoreOwnerEdit, ScoreProjectTiming, ScoreMeter } from '../../../score/types.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { createMeterFields } from './meter-fields.js';
import { createScorePropertyFields } from './property-fields.js';

export type ProjectTimingTarget = { id: string; position: DirectionPosition; glyphIds: string[] } & (
  | { kind: 'project-meter'; value: ProjectMeterEvent }
  | { kind: 'project-tempo'; value: ProjectTempoEvent }
);
export type ProjectTimingPreset =
  | { kind: 'project-meter'; groups?: ScoreMeter[]; symbol?: 'normal' | 'common' | 'cut' }
  | { kind: 'project-tempo'; bpm?: number; ramp?: 'accelerando' | 'ritardando' };
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function projectTimingTargets(timing: ScoreProjectTiming | undefined, glyphs: Readonly<Record<string, string>> | undefined, index: ScoreIndex): ProjectTimingTarget[] {
  if (!timing || !index.parts.length) return [];
  function location(id: string) {
    const glyphIds = Object.keys(glyphs ?? {}).filter(key => glyphs![key] === id);
    const declaration = index.declarations.find(value => glyphIds.includes(value.id));
    const annotation = index.annotations.find(value => glyphIds.includes(value.id));
    const position = declaration ? { partId: declaration.partId, measureIndex: declaration.measureIndex, offset: declaration.offset, staff: declaration.staff, voice: null }
      : annotation?.position ?? { partId: index.parts[0]!.id, measureIndex: 0, offset: '0', staff: null, voice: null };
    return { id, position, glyphIds };
  }
  return [
    ...(timing.meter ?? []).map((value): ProjectTimingTarget => ({ ...location(value.id), kind: 'project-meter', value })),
    ...(timing.tempo ?? []).map((value): ProjectTimingTarget => ({ ...location(value.id), kind: 'project-tempo', value })),
  ];
}
export function isProjectTiming(target: object): target is ProjectTimingTarget { return 'kind' in target && (target.kind === 'project-meter' || target.kind === 'project-tempo'); }
export function projectTimingLabel(target: ProjectTimingTarget): string {
  const value = target.kind === 'project-meter' ? target.value.groups.map(group => `${group.beats}/${group.beatType}`).join(' + ')
    : `${target.value.bpm}${target.value.ramp ? ` → ${target.value.ramp.endBpm}` : ''} BPM`;
  return `${t(target.kind === 'project-meter' ? 'Project time signature' : 'Project tempo')} · ${value} · ${t('Project beat')} ${target.value.at}`;
}

export function createProjectTimingProperties(options: {
  category: ProjectTimingTarget['kind']; target?: ProjectTimingTarget | undefined; at: string; preset?: ProjectTimingPreset | undefined;
  onSubmit(): void; onCancel(): void; onReload(): void;
}) {
  const element = document.createElement('div'); element.className = 'score-annotation-properties';
  const group = document.createElement('div'); group.className = 'score-property-group'; element.append(group);
  const fields = createScorePropertyFields(group, 'project-timing');
  const target = options.target, kind = target?.kind ?? options.category;
  let busy = false, stale = false, generation = 0;
  const title = document.createElement('output'); title.dataset.label = kind === 'project-meter' ? 'Project time signature' : 'Project tempo'; title.textContent = t(title.dataset.label); group.append(title);
  const at = fields.input('at', target?.value.at ?? options.at, 'Project beat');
  let read: () => ScoreOwnerEdit[];
  if (kind === 'project-meter') {
    const value = target?.kind === kind ? target.value : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const meter = createMeterFields({ parent: group, fields, value: value ?? { groups: preset?.groups ?? [{ beats: 4, beatType: 4 }], ...(preset?.symbol ? { symbol: preset.symbol } : {}) }, onChange: () => { generation++; } });
    const pickup = () => { try { meter.showPickup(true, new Fraction(at.value).equals(0) ? 'Pickup length (quarter notes)' : 'First bar length (quarter notes)'); } catch { meter.showPickup(false); } };
    at.addEventListener('input', pickup); pickup();
    read = () => {
      const { pickup, ...next } = meter.read(), position = at.value.trim();
      if (value && position === value.at && JSON.stringify(next.groups) === JSON.stringify(value.groups) && next.symbol === (value.symbol ?? 'normal') && (pickup ?? null) === (value.pickup ?? value.firstBarLength ?? null)) return [];
      return [{ type: 'set-project-meter', at: position, ...next, ...(new Fraction(position).equals(0) ? { pickup: pickup ?? null } : { firstBarLength: pickup ?? null }), ...(target ? { eventId: target.id } : {}) }];
    };
  } else {
    const value = target?.kind === kind ? target.value : undefined, preset = options.preset?.kind === kind ? options.preset : undefined;
    const bpm = fields.input('bpm', String(value?.bpm ?? preset?.bpm ?? 120), 'Tempo (BPM)', 'number'); bpm.min = '0.000001'; bpm.step = 'any'; bpm.required = true;
    const gradual = fields.input('gradual', '', 'Gradual tempo', 'checkbox'); gradual.checked = !!value?.ramp || !!preset?.ramp;
    const range = document.createElement('div'); range.className = 'score-property-group'; group.append(range);
    const endAt = fields.input('end', value?.ramp?.endAt ?? new Fraction(target?.value.at ?? options.at).add(4).toFraction(), 'End beat', 'text', range);
    const endBpm = fields.input('end-bpm', String(value?.ramp?.endBpm ?? Number(bpm.value) * (preset?.ramp === 'ritardando' ? .8 : 1.2)), 'End tempo (BPM)', 'number', range); endBpm.min = '0.000001'; endBpm.step = 'any'; endBpm.required = true;
    const sync = () => { range.hidden = !gradual.checked; }; gradual.addEventListener('change', sync); sync();
    read = () => {
      const next = { at: at.value.trim(), bpm: Number(bpm.value), ...(gradual.checked ? { ramp: { endAt: endAt.value.trim(), endBpm: Number(endBpm.value) } } : {}) };
      if (value && next.at === value.at && next.bpm === value.bpm && JSON.stringify(next.ramp) === JSON.stringify(value.ramp)) return [];
      return [{ type: 'set-project-tempo', ...next, ...(target ? { eventId: target.id } : {}) }];
    };
  }
  const actions = document.createElement('div'); actions.className = 'score-property-group'; element.append(actions);
  const apply = fields.button('Apply', options.onSubmit, actions), cancel = fields.button('Cancel', options.onCancel, actions), reload = fields.button('Reload fields', options.onReload, actions);
  apply.dataset.scoreAction = 'apply-annotation'; cancel.dataset.scoreAction = 'cancel-annotation'; reload.hidden = true;
  const status = document.createElement('output'); status.dataset.label = 'The score changed. Reload these fields.'; status.textContent = t(status.dataset.label); status.hidden = true; element.append(status);
  function refresh() { for (const control of fields.controls) control.disabled = busy || stale; cancel.disabled = false; reload.disabled = busy; }
  element.addEventListener('input', () => { generation++; }); element.addEventListener('change', () => { generation++; });
  element.addEventListener('keydown', event => {
    if (event.defaultPrevented || isImeKeyboardEvent(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onCancel(); }
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !apply.disabled) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); }
  });
  return {
    element, category: kind, targetId: target?.id, generation: () => generation, translate() {},
    edits() { if (apply.disabled) return []; for (const field of fields.controls) if (field.isConnected && field instanceof HTMLInputElement && !field.disabled && !field.closest('[hidden]') && !field.reportValidity()) return []; return read(); },
    setBusy(value: boolean) { busy = value; refresh(); }, invalidate() { stale = true; reload.hidden = status.hidden = false; refresh(); },
    focus() { at.focus(); }, dispose() { element.remove(); },
  };
}
