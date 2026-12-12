import { DEFAULT_OSSIA_SIZE, type ScoreStaffRoleEdit, type ScoreStaffRoleInspection, type ScoreStaffRolePosition } from '../../../score/staff-role-types.js';
import type { indexMusicXml } from '../../../score/index.js';
import { createScoreIconButton } from './icon-button.js';
import { scorePartLabel, scorePositionLabel } from './labels.js';
import { createScorePropertyFields } from './property-fields.js';

const roleLabels = { regular: 'Regular', alternate: 'Alternate notation', cue: 'Cue staff', editorial: 'Editorial staff', ossia: 'Ossia staff' } as const;

export function createStaffRoleProperties(options: {
  index: ReturnType<typeof indexMusicXml>;
  position: ScoreStaffRolePosition;
  t(text: string, values?: Record<string, string>): string;
  onSubmit(): void;
  onCancel(): void;
  onReload(): void;
  onOpenSource(): void;
}) {
  const { t } = options;
  const element = document.createElement('div');
  element.className = 'score-annotation-properties score-staff-role-properties';
  const location = document.createElement('output');
  const fields = document.createElement('div'); fields.className = 'score-property-group';
  const actions = document.createElement('div'); actions.className = 'score-property-group';
  const status = document.createElement('span'); status.setAttribute('role', 'status');
  const { select, input, button } = createScorePropertyFields(fields, 'staff-role');
  const control = select('role', [['regular', roleLabels.regular], ['alternate', roleLabels.alternate], ['ossia', roleLabels.ossia]], 'regular', 'Staff playback');
  const alternate = control.options[1]!;
  const effective = document.createElement('option');
  effective.disabled = true; effective.hidden = true;
  control.append(effective);
  const size = input('size', String(DEFAULT_OSSIA_SIZE), 'Staff size (%)', 'number');
  size.required = true; size.min = '50'; size.max = '100'; size.step = '1';
  const restore = createScoreIconButton('', 'M4 11a8 8 0 1 1 2 6M4 5v6h6');
  fields.append(restore);
  const apply = button('Apply', options.onSubmit, actions);
  const openSource = button('Open source', options.onOpenSource, actions);
  const cancel = button('Cancel', options.onCancel, actions);
  const reload = button('Reload fields', options.onReload, actions);
  element.append(location, fields, actions, status);

  let inspection: ScoreStaffRoleInspection | undefined;
  let busy = false, stale = false, project = false, canOpenSource = false;
  let choice: ScoreStaffRoleEdit['role'] | undefined;
  const isOssia = () => (choice === undefined ? inspection?.role : choice) === 'ossia';
  const invalidSize = () => isOssia() && !size.validity.valid;
  function translate() {
    const position = inspection?.position ?? options.position;
    location.textContent = [scorePartLabel(options.index.view.parts, position.partId), scorePositionLabel(options.index, position),
      t('Staff {staff}', { staff: String(position.staff) })].join(' · ');
    const caption = t('Staff playback');
    if (inspection && !effective.hidden) {
      const role = inspection.role === null ? t('Unknown') : t(roleLabels[inspection.role]);
      effective.textContent = choice === null ? t('Inherited') : inspection.declaredHere ? role : `${role} · ${t('Inherited')}`;
    }
    const restoreLabel = t('Restore inheritance for {field}', { field: caption });
    restore.setAttribute('aria-label', restoreLabel); restore.dataset.tooltip = restoreLabel;
    status.textContent = stale ? t('The score changed. Reload these fields.') : !inspection ? t('Reading staff playback…')
      : invalidSize() ? t('Use a whole number from 50 to 100.') : '';
    status.hidden = !status.textContent;
  }
  function refresh() {
    fields.hidden = !inspection;
    control.disabled = busy || stale || project;
    size.parentElement!.hidden = !isOssia();
    size.disabled = control.disabled || !isOssia();
    restore.hidden = project;
    restore.disabled = control.disabled || !inspection?.declaredHere || choice === null;
    apply.hidden = !inspection || project;
    const resized = isOssia() && size.valueAsNumber !== inspection?.size;
    apply.disabled = apply.hidden || control.disabled || invalidSize() || choice === undefined && !resized;
    openSource.hidden = !canOpenSource; openSource.disabled = busy || stale;
    reload.hidden = !stale; reload.disabled = busy; cancel.disabled = busy;
  }
  function selectEffective(value: string) {
    effective.hidden = false;
    effective.value = value;
    control.value = value;
  }
  control.addEventListener('change', () => {
    const value = control.value;
    if (control.disabled || !inspection || value !== 'regular' && value !== 'alternate' && value !== 'ossia') return;
    effective.hidden = true;
    choice = inspection.declaredHere && value === inspection.role ? undefined : value;
    refresh(); translate();
  });
  function resize() {
    if (size.disabled || !inspection) return;
    if (choice === undefined && !inspection.declaredHere) {
      if (size.valueAsNumber === inspection.size) selectEffective('inherit');
      else { effective.hidden = true; control.value = 'ossia'; }
    }
    refresh(); translate();
  }
  size.addEventListener('input', resize);
  size.addEventListener('change', resize);
  restore.addEventListener('click', () => {
    if (restore.disabled) return;
    choice = null;
    selectEffective('inherit');
    translate(); refresh(); control.focus();
  });
  translate(); refresh();

  return {
    element, translate,
    show(result: ScoreStaffRoleInspection, sourceAvailable: boolean, projectView: boolean) {
      inspection = result; canOpenSource = sourceAvailable; project = projectView;
      alternate.disabled = result.position.staff === 1;
      const role = result.role;
      size.value = String(result.size ?? DEFAULT_OSSIA_SIZE);
      if (role === 'regular' || role === 'alternate' || role === 'ossia') {
        if (result.declaredHere) control.value = role;
        else selectEffective('inherit');
      } else selectEffective(role ?? 'unknown');
      refresh(); translate();
    },
    command(): ScoreStaffRoleEdit | undefined {
      if (apply.disabled || !inspection) return;
      const position = inspection.position;
      if (isOssia()) return { type: 'set-staff-role', position, role: 'ossia', size: size.valueAsNumber };
      if (choice !== undefined) return { type: 'set-staff-role', position, role: choice };
    },
    focus() { (stale ? reload : canOpenSource ? openSource : control.disabled || !inspection ? cancel : control).focus({ preventScroll: true }); },
    setBusy(value: boolean) { busy = value; refresh(); },
    invalidate() { stale = true; translate(); refresh(); },
    dispose() { element.remove(); },
  };
}
