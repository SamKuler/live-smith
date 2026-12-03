import { SCORE_CLEFS } from '../../../score/clefs.js';
import type { readScoreStaffStructure } from '../../../score/staff-structure-context.js';
import type { ScoreStaffStructureEdit } from '../../../score/staff-structure-types.js';
import type { ScorePart } from '../../../score/types.js';
import { clefChoices, CLEF_OCTAVE_CHOICES } from './clef-labels.js';
import { scorePartLabel } from './labels.js';
import { createScorePropertyFields, setScoreFieldChoices } from './property-fields.js';

type StaffPart = { part: ScorePart; structure: ReturnType<typeof readScoreStaffStructure> };
type StaffChoice = { partId?: string; staff?: number };
type StaffMode = ScoreStaffStructureEdit['type'];

export function createStaffStructureProperties(options: {
  mode: StaffMode;
  parts: StaffPart[];
  selected: StaffChoice;
  t(message: string, values?: Record<string, string>): string;
  liveLinked(): boolean;
  onSubmit(): void;
  onCancel(): void;
  onReload(): void;
}) {
  const { mode, t } = options, adding = mode === 'add-staff';
  const element = document.createElement('div');
  element.className = 'score-annotation-properties score-part-properties';
  element.tabIndex = -1;
  const fields = createScorePropertyFields(element, mode);
  let parts = options.parts, busy = false, stale = false;
  const staleNotice = document.createElement('output');
  staleNotice.dataset.label = 'The score changed. Reload these fields before applying.';
  element.append(staleNotice);
  const part = fields.select('part', [], '', 'Part');
  const staff = fields.select('staff', [], '', adding ? 'Reference staff' : 'Staff');
  const side = adding ? fields.select('side', [['above', 'Above'], ['below', 'Below']], 'below', 'Placement') : undefined;
  const clef = adding ? fields.select('clef', [], '', 'Clef', element, false) : undefined;
  const octave = adding ? fields.select('octave', CLEF_OCTAVE_CHOICES, '0', 'Octave') : undefined;
  const impact = document.createElement('output'), live = document.createElement('output');
  element.append(impact, live);
  const apply = fields.button(adding ? 'Add staff' : 'Delete', options.onSubmit, element);
  apply.dataset.scoreAction = mode;
  const cancel = fields.button('Cancel', options.onCancel, element);
  const reload = fields.button('Reload staff fields', options.onReload, element);

  const selectedPart = () => parts.find(entry => entry.part.id === part.value)?.structure;
  const selectedStaff = () => selectedPart()?.staves.find(entry => entry.staff === Number(staff.value));

  function diagnostic() {
    const structure = selectedPart(), target = selectedStaff();
    if (!structure || !target) return;
    if (!adding && structure.minimumStaffCount < 2)
      return 'A part must keep at least one staff. Use Delete part to remove it.';
  }

  function command(): ScoreStaffStructureEdit | undefined {
    const target = selectedStaff();
    if (stale || !target || diagnostic()) return;
    if (!adding) return { type: 'delete-staff', partId: part.value, staff: target.staff };
    const value = SCORE_CLEFS.find(value => value === clef?.value);
    return {
      type: 'add-staff', partId: part.value, referenceStaff: target.staff,
      side: side?.value === 'above' ? 'above' : 'below',
      ...(value ? { clef: { clef: value, octaveChange: Number(octave?.value) } } : {}),
    };
  }

  function refresh() {
    const target = selectedStaff(), notice = diagnostic();
    const text = notice ? t(notice) : !adding && target ? t(target.noteCount === 1 ? 'Delete staff {staff} and its {count} note.' : 'Delete staff {staff} and its {count} notes.', {
      staff: String(target.staff), count: String(target.noteCount),
    }) : '';
    impact.textContent = text;
    impact.hidden = stale || !text;
    live.hidden = adding || stale || !target || !!notice || !options.liveLinked();
    staleNotice.hidden = reload.hidden = !stale;
    for (const control of fields.controls) control.disabled = busy || stale;
    cancel.disabled = reload.disabled = busy;
    apply.disabled ||= !command();
    if (octave) octave.closest('label')!.hidden = !clef?.value;
  }

  function staffChoices(selected = staff.value) {
    const choices = (selectedPart()?.staves ?? []).map(({staff}) => [String(staff), t('Staff {staff}', {staff:String(staff)})] as const);
    staff.value = '';
    setScoreFieldChoices(staff, [['', t('Select staff')], ...choices]);
    staff.value = choices.some(([id]) => id === selected) ? selected : '';
  }
  function partChoices(selected = part.value) {
    const available = parts.map(({part}) => part);
    const choices = available.map(({id}) => [id, scorePartLabel(available, id)] as const);
    part.value = '';
    setScoreFieldChoices(part, [['', t('Select part')], ...choices]);
    part.value = choices.some(([id]) => id === selected) ? selected : '';
  }
  function translate() {
    for (const node of element.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = t(node.dataset.label!);
    partChoices();
    staffChoices();
    if (clef) setScoreFieldChoices(clef, [['', t('Inherit reference clef')], ...clefChoices()]);
    live.textContent = t('Live Link may also remove the corresponding notes from the linked Clip.');
    refresh();
  }

  part.addEventListener('change', () => { staffChoices(''); refresh(); });
  for (const field of [staff, side, clef, octave]) field?.addEventListener('change', refresh);
  translate();
  partChoices(options.selected.partId ?? '');
  staffChoices(options.selected.staff === undefined ? '' : String(options.selected.staff));
  refresh();
  return {
    element, command, translate,
    focus() { (stale ? reload : part.value ? staff : part).focus(); },
    invalidate() { stale = true; refresh(); },
    reload(next: StaffPart[]) { parts = next; stale = false; partChoices(); staffChoices(''); refresh(); },
    setBusy(value: boolean) { busy = value; refresh(); },
    dispose() { element.remove(); },
  };
}
