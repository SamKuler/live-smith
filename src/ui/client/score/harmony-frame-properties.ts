import { validateHarmonyFrame, type FrameNote, type HarmonyFrame, type HarmonyFrameFields, type ImportedFrameIssue } from '../../../score/harmony-frame.js';
import { MAX_SCORE_EDIT_COMMANDS } from '../../../score/types.js';
import { midiToPitch } from '../../../score/pitch-arithmetic.js';
import { createScoreIcon, removeScoreRowIcon } from './icon-button.js';
import { writtenPitchLabel } from './labels.js';

type FrameView = { frame?: HarmonyFrame; printFrame?: boolean; frameIssue?: ImportedFrameIssue };
const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
function sameFrame(left: HarmonyFrame, right?: HarmonyFrame) {
  return !!right && left.strings === right.strings && left.frets === right.frets && left.unplayed === right.unplayed &&
    left.firstFret?.value === right.firstFret?.value && left.firstFret?.text === right.firstFret?.text &&
    left.firstFret?.location === right.firstFret?.location && left.notes.length === right.notes.length &&
    left.notes.every((note, i) => { const other = right.notes[i]!; return note.string === other.string && note.fret === other.fret &&
      note.fingering === other.fingering && note.barre === other.barre; });
}
export function harmonyFrameProperties(parent: HTMLElement, original: FrameView, tuning: () => readonly (number | undefined)[] | undefined, changed: () => void) {
  const fieldset = document.createElement('fieldset'); fieldset.className = 'score-frame-fields'; parent.append(fieldset);
  const editor = document.createElement('div'), settings = document.createElement('div'), grid = document.createElement('div');
  const selected = document.createElement('div'), message = document.createElement('output'), selectedName = document.createElement('output');
  editor.className = 'score-frame-editor'; settings.className = selected.className = 'score-property-group'; grid.className = 'score-frame-grid';
  message.setAttribute('aria-live', 'polite');
  const translations: (() => void)[] = [];
  function caption(node: HTMLElement, text: string) { const sync = () => { node.textContent = t(text); }; translations.push(sync); sync(); }
  function action(parent: HTMLElement, text: string, fn: () => void) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary score-frame-action';
    const name = document.createElement('span'); caption(name, text);
    button.append(createScoreIcon(text === 'Add diagram' ? 'M12 4v16M4 12h16' : removeScoreRowIcon), name); parent.append(button);
    button.addEventListener('click', fn); return button;
  }
  function label(control: HTMLElement, text: string, parent: HTMLElement) {
    const label = document.createElement('label'), name = document.createElement('span'); caption(name, text); label.append(name, control); parent.append(label);
  }
  function input(text: string, name: string, type: string, parent: HTMLElement) {
    const control = document.createElement('input'); control.name = 'frame-' + name; control.type = type; label(control, text, parent); return control;
  }
  function select(text: string, name: string, values: [string, string][], parent: HTMLElement) {
    const control = document.createElement('select'); control.name = 'frame-' + name;
    for (const [value, title] of values) { const option = document.createElement('option'); option.value = value; caption(option, title); control.append(option); }
    label(control, text, parent); return control;
  }
  let frame = original.frame ? { ...original.frame, notes: original.frame.notes.map(note => ({ ...note })) } : undefined;
  let retained = !!original.frameIssue, cursor = { string: 1, fret: 0 }, issue = '';
  const create = action(fieldset, 'Add diagram', () => {
    frame = { strings: tuning()?.length ?? 6, frets: 4, notes: [] }; retained = false; load(); refresh(); changed();
    grid.querySelector<HTMLButtonElement>('button')?.focus();
  });
  const remove = action(fieldset, 'Remove diagram', () => { frame = undefined; retained = false; refresh(); changed(); create.focus(); });
  fieldset.append(editor, message); editor.append(settings, grid, selected);
  const strings = input('Strings', 'strings', 'number', settings), frets = input('Frets', 'frets', 'number', settings);
  const first = input('First fret', 'first', 'number', settings), firstText = input('Fret label', 'first-text', 'text', settings);
  const side = select('Label side', 'side', [['', 'Automatic'], ['left', 'Left'], ['right', 'Right']], settings);
  const muted = select('Unplayed strings', 'unplayed', [['auto', 'Automatic'], ['x', 'Cross'], ['blank', 'Blank'], ['custom', 'Custom']], settings);
  const custom = input('Unplayed mark', 'unplayed-text', 'text', settings);
  const print = input('Show diagram on score', 'print', 'checkbox', settings);
  strings.min = '2'; frets.min = first.min = '1';
  selected.append(selectedName);
  const finger = input('Fingering', 'finger', 'text', selected);
  const barre = select('Barre', 'barre', [['', 'None'], ['start', 'Start'], ['stop', 'End']], selected);
  const clear = action(selected, 'Remove finger', () => {
    if (!frame) return;
    frame.notes = frame.notes.filter(note => !atCursor(note)); refresh(); changed();
  });
  function load() {
    if (!frame) return;
    strings.value = String(frame.strings); frets.value = String(frame.frets); first.value = String(frame.firstFret?.value ?? 1);
    firstText.value = frame.firstFret?.text ?? ''; side.value = frame.firstFret?.location ?? '';
    muted.value = frame.unplayed === undefined ? 'auto' : frame.unplayed === '' ? 'blank' : frame.unplayed === 'x' ? 'x' : 'custom';
    custom.value = frame.unplayed ?? ''; print.checked = original.printFrame !== false;
  }
  function atCursor(note: FrameNote) { return note.string === cursor.string && note.fret === cursor.fret; }
  function updateMessage() {
    issue = '';
    if (frame) try { validateHarmonyFrame(frame); } catch (error) { issue = (error as Error).message; }
    const imported = retained && original.frameIssue;
    message.textContent = imported ? [t('Strings') + ' ' + (imported.strings ?? '—'), t('Frets') + ' ' + (imported.frets ?? '—'), t(imported.reason)].join(' · ') : t(issue);
    message.hidden = !message.textContent;
  }
  function refreshReference() {
    const reference = frame ? tuning() : undefined, open = reference?.length === frame?.strings ? reference?.[cursor.string - 1] : undefined;
    const pitch = open === undefined ? undefined : open + cursor.fret;
    selectedName.textContent = [t('String') + ' ' + cursor.string, t('Fret') + ' ' + cursor.fret,
      ...(Number.isInteger(pitch) && pitch! >= 12 && pitch! <= 127 ? [writtenPitchLabel(midiToPitch(pitch!))] : [])].join(' · ');
  }
  function refreshSelection() {
    refreshReference();
    const note = frame?.notes.find(atCursor);
    finger.disabled = clear.disabled = !note; barre.disabled = !note || !cursor.fret;
    finger.value = note?.fingering ?? ''; barre.value = note?.barre ?? '';
  }
  function refreshGrid() {
    grid.replaceChildren();
    if (!frame) return;
    const { strings, frets } = frame, first = frame.firstFret?.value ?? 1;
    if (![strings, frets, first].every(Number.isSafeInteger) || strings < 2 || frets < 1 || first < 1 || strings * (frets + 1) > MAX_SCORE_EDIT_COMMANDS) return;
    cursor.string = Math.min(cursor.string, strings);
    if (cursor.fret && (cursor.fret < first || cursor.fret - first >= frets)) cursor.fret = 0;
    grid.style.setProperty('--frame-strings', String(strings));
    const heading = (text: string) => { const label = document.createElement('span'); label.textContent = text; grid.append(label); };
    heading(''); for (let string = strings; string >= 1; string--) heading(String(string));
    const notes = new Map(frame.notes.map(note => [note.string + ':' + note.fret, note]));
    for (let row = 0; row <= frets; row++) for (let string = strings; string >= 1; string--) {
      const fret = row ? first + row - 1 : 0, note = notes.get(string + ':' + fret);
      if (string === strings) heading(String(fret));
      const cell = document.createElement('button'); cell.type = 'button'; cell.dataset.string = String(string); cell.dataset.fret = String(fret);
      cell.tabIndex = atCursor({ string, fret }) ? 0 : -1;
      cell.setAttribute('aria-label', t('String') + ' ' + string + ' · ' + t('Fret') + ' ' + fret);
      cell.setAttribute('aria-pressed', String(!!note)); cell.textContent = note?.fingering || (note?.barre === 'start' ? '╭' : note?.barre === 'stop' ? '╮' : note ? fret ? '●' : '○' : fret ? '·' : '—');
      grid.append(cell);
    }
  }
  function refresh() {
    create.hidden = !!frame || retained; remove.hidden = !frame && !retained; editor.hidden = !frame;
    custom.closest('label')!.hidden = muted.value !== 'custom'; refreshGrid(); refreshSelection(); updateMessage();
  }
  function cellOf(event: Event) { return (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-string]'); }
  grid.addEventListener('click', event => {
    const cell = cellOf(event); if (!cell || !frame) return;
    cursor = { string: Number(cell.dataset.string), fret: Number(cell.dataset.fret) };
    if (!frame.notes.some(atCursor)) {
      const previous = frame.notes.find(note => note.string === cursor.string && !note.barre);
      if (previous) previous.fret = cursor.fret; else frame.notes.push({ ...cursor });
    }
    refresh(); grid.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus(); changed();
  });
  grid.addEventListener('keydown', event => {
    const cell = cellOf(event); if (!cell || !frame) return;
    const first = frame.firstFret?.value ?? 1, string = Number(cell.dataset.string), fret = Number(cell.dataset.fret);
    const row = fret ? fret - first + 1 : 0;
    const next = { ArrowLeft: [string + 1, row], ArrowRight: [string - 1, row], ArrowUp: [string, row - 1], ArrowDown: [string, row + 1] }[event.key];
    if (!next) return;
    event.preventDefault(); event.stopPropagation();
    const nextRow = next[1]!, target = grid.querySelector<HTMLButtonElement>(`[data-string="${next[0]}"][data-fret="${nextRow < 0 ? -1 : nextRow ? first + nextRow - 1 : 0}"]`);
    if (target) { cell.tabIndex = -1; target.tabIndex = 0; cursor = { string: Number(target.dataset.string), fret: Number(target.dataset.fret) }; refreshSelection(); target.focus(); }
  });
  settings.addEventListener('input', event => {
    if (!frame) return;
    const control = event.target;
    if (control === strings) frame.strings = strings.valueAsNumber;
    if (control === frets) frame.frets = frets.valueAsNumber;
    if (control === first || control === firstText || control === side) {
      const initial = original.frame?.firstFret;
      const value = first.valueAsNumber, text = firstText.value, location = side.value as 'left' | 'right' | '';
      if (value === 1 && !text && !location && !initial) delete frame.firstFret;
      else frame.firstFret = { value, ...(text || initial?.text === '' ? { text } : {}), ...(location ? { location } : {}) };
    }
    if (control === custom || control === muted) {
      if (muted.value === 'auto') delete frame.unplayed; else frame.unplayed = muted.value === 'blank' ? '' : muted.value === 'x' ? 'x' : custom.value;
    }
    refresh();
  });
  selected.addEventListener('input', event => {
    const note = frame?.notes.find(atCursor); if (!note) return;
    if (event.target === finger) { if (finger.value) note.fingering = finger.value; else delete note.fingering; }
    if (event.target === barre) { if (barre.value) note.barre = barre.value as 'start' | 'stop'; else delete note.barre; }
    refreshGrid(); updateMessage();
  });
  load(); refresh();
  return { fieldset, refreshReference, translate() { for (const sync of translations) sync(); refresh(); }, changes(): HarmonyFrameFields {
    if (issue) throw new Error(t(issue));
    const value = frame && !sameFrame(frame, original.frame) ? { frame } : !frame && !retained && (original.frame || original.frameIssue) ? { frame: null } : {};
    return { ...value, ...(frame && print.checked !== (original.printFrame !== false) ? { printFrame: print.checked } : {}) };
  } };
}
