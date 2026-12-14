import { DEFAULT_SCORE_SHORTCUTS, INVALID_SCORE_SHORTCUT_CONFIG, MAX_SCORE_SHORTCUT_JSON_LENGTH, SCORE_COMMANDS, changeScoreShortcut, scoreShortcutContextError, scoreShortcutFromEvent, validateScoreShortcutConfig,
  type ScoreCommandId, type ScoreShortcutConfig, type ScoreShortcutPreferences } from '../../../score/shortcuts.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { createScoreShortcutHelp, translateScoreShortcutHelp } from './command-presentation.js';
import { closeScoreIcon, createScoreIcon } from './icon-button.js';

export function createScoreShortcutSettings(options: {
  preferences(): ScoreShortcutPreferences | undefined;
  save?(config: ScoreShortcutConfig, expectedRevision: number): Promise<void>;
  closed(): void;
}) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values) ?? text;
  const named = <T extends HTMLElement>(element: T, label: string) => {
    element.dataset.label = label;
    element.textContent = t(label);
    return element;
  };
  const button = (label?: string) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'secondary';
    return label ? named(element, label) : element;
  };
  const element = document.createElement('dialog');
  element.className = 'score-shortcut-dialog';
  const help = createScoreShortcutHelp();
  const header = document.createElement('header');
  header.className = 'score-shortcut-header';
  const close = button();
  close.className = 'icon-button';
  close.dataset.iconLabel = 'Close';
  close.append(createScoreIcon(closeScoreIcon));
  header.append(help.querySelector('h2')!, close);
  element.append(header);
  let pending = false;
  let target: ScoreCommandId | undefined;
  let proposed: ScoreShortcutConfig | undefined;
  let conflicting: ScoreCommandId[] = [];
  let statusMessage = '';
  let returnFocus: HTMLElement | undefined;
  const config = () => options.preferences()?.config ?? DEFAULT_SCORE_SHORTCUTS;
  const rows: { id: ScoreCommandId; edit: HTMLButtonElement; restore: HTMLButtonElement }[] = [];

  const actions = document.createElement('div');
  actions.className = 'score-shortcut-actions';
  const restoreAll = button('Restore all defaults'), importJson = button('Import JSON'), exportJson = button('Export JSON');
  actions.append(restoreAll, importJson, exportJson);

  const editor = document.createElement('div');
  editor.className = 'score-shortcut-editor';
  editor.hidden = true;
  const captureLabel = document.createElement('label'), prompt = document.createElement('span');
  const capture = document.createElement('input');
  capture.name = 'score-shortcut-capture';
  capture.type = 'text';
  capture.readOnly = true;
  captureLabel.append(prompt, capture);
  const problem = document.createElement('p');
  problem.setAttribute('role', 'alert');
  const replace = button('Replace shortcut'), cancel = button('Cancel');
  editor.append(captureLabel, problem, replace, cancel);

  const transfer = document.createElement('div');
  transfer.className = 'score-shortcut-editor';
  transfer.hidden = true;
  const jsonLabel = document.createElement('label'), json = document.createElement('textarea');
  json.name = 'score-shortcut-json';
  json.rows = 6;
  json.maxLength = MAX_SCORE_SHORTCUT_JSON_LENGTH;
  jsonLabel.append(named(document.createElement('span'), 'Shortcut JSON'), json);
  const apply = button('Apply shortcuts'), closeTransfer = button('Done');
  transfer.append(jsonLabel, apply, closeTransfer);
  const status = document.createElement('p');
  status.className = 'score-shortcut-status';
  status.setAttribute('role', 'status');

  if (options.save) {
    element.append(actions, editor, transfer, status);
    for (const keys of help.querySelectorAll<HTMLElement>('[data-score-shortcut]')) {
      const id = keys.dataset.scoreShortcut as ScoreCommandId;
      const edit = button(), restore = button();
      edit.dataset.shortcutEdit = id;
      restore.className = 'icon-button';
      restore.dataset.shortcutRestore = id;
      restore.append(createScoreIcon('M4 11a8 8 0 1 1 2 6M4 5v6h6'));
      keys.parentElement!.classList.add('score-shortcut-binding');
      keys.replaceWith(edit, restore);
      edit.append(keys);
      edit.addEventListener('click', () => begin(id, edit));
      restore.addEventListener('click', () => {
        if (pending) return;
        begin(id, edit, false);
        void propose(changeScoreShortcut(config(), id));
      });
      rows.push({ id, edit, restore });
    }
  }
  element.append(help);

  function refresh() {
    const preferences = options.preferences();
    const disabled = pending || !preferences?.config;
    element.setAttribute('aria-label', t('Keyboard shortcuts'));
    close.title = t('Close');
    close.setAttribute('aria-label', close.title);
    const bindings = config();
    translateScoreShortcutHelp(help, undefined, bindings);
    for (const { id, edit, restore } of rows) {
      const command = t(SCORE_COMMANDS[id].label);
      const keys = edit.textContent ?? '';
      edit.setAttribute('aria-label', t('Change shortcut for {command} ({keys})', { command, keys }));
      restore.setAttribute('aria-label', t('Restore default shortcut for {command}', { command }));
      restore.title = t('Restore default');
      edit.disabled = disabled;
      const customized = Object.hasOwn(bindings.overrides, id);
      restore.hidden = !customized;
      restore.disabled = disabled || !customized;
    }
    restoreAll.disabled = disabled || !Object.keys(bindings.overrides).length;
    importJson.disabled = exportJson.disabled = apply.disabled = disabled;
    capture.disabled = replace.disabled = pending;
    editor.hidden = !target;
    captureLabel.hidden = !!proposed;
    replace.hidden = !proposed;
    problem.hidden = !conflicting.length;
    if (target) prompt.textContent = t('Press a shortcut for {command}', { command: t(SCORE_COMMANDS[target].label) });
    if (conflicting.length) {
      const commands = new Intl.ListFormat(document.documentElement.lang || 'en').format(conflicting.map(id => t(SCORE_COMMANDS[id].label)));
      problem.textContent = t('Shortcut already assigned to {commands}. Replace it?', { commands });
    }
    const message = statusMessage || (preferences?.config === null ? 'Saved shortcuts could not be read.' : '');
    status.hidden = !message;
    status.textContent = t(message);
  }

  function clearEditor(restoreFocus = false) {
    const anchor = returnFocus;
    target = proposed = returnFocus = undefined;
    conflicting = [];
    refresh();
    if (restoreFocus) anchor?.focus();
  }
  function begin(id: ScoreCommandId, anchor: HTMLElement, focus = true) {
    transfer.hidden = true;
    target = id;
    proposed = undefined;
    conflicting = [];
    returnFocus = anchor;
    statusMessage = '';
    refresh();
    if (focus) capture.focus();
  }
  async function save(next: ScoreShortcutConfig, anchor?: HTMLElement) {
    const preferences = options.preferences();
    if (!options.save || !preferences?.config || pending) return;
    const revision = preferences.revision;
    statusMessage = '';
    clearEditor();
    pending = true;
    refresh();
    try {
      await options.save(next, revision);
      if (element.open) statusMessage = 'Shortcuts saved.';
    } catch (reason) {
      if (element.open) statusMessage = reason instanceof Error ? reason.message : 'Shortcuts could not be saved.';
    } finally {
      pending = false;
      refresh();
      if (element.open && anchor) (anchor.matches(':disabled') ? close : anchor).focus();
    }
  }
  async function propose(change: ReturnType<typeof changeScoreShortcut>) {
    if (change.conflicts.length) {
      proposed = change.next;
      conflicting = change.conflicts;
      refresh();
      cancel.focus();
    } else await save(change.next, returnFocus);
  }
  capture.addEventListener('keydown', event => {
    if (!target || pending || event.repeat || isImeKeyboardEvent(event)) return;
    if (['Control', 'Meta', 'Shift', 'Alt', 'Tab'].includes(event.key)) return;
    const shortcut = scoreShortcutFromEvent(event);
    if (!shortcut) {
      statusMessage = 'Choose a letter H–Z, a digit, or an existing score key combination.';
      refresh();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const error = scoreShortcutContextError(target, shortcut);
    if (error) { statusMessage = error; refresh(); return; }
    statusMessage = '';
    void propose(changeScoreShortcut(config(), target, shortcut));
  });
  replace.addEventListener('click', () => { if (proposed) void save(proposed, returnFocus); });
  cancel.addEventListener('click', () => { statusMessage = ''; clearEditor(true); });
  restoreAll.addEventListener('click', () => { transfer.hidden = true; void save(DEFAULT_SCORE_SHORTCUTS, restoreAll); });

  function showTransfer(exporting: boolean) {
    statusMessage = '';
    clearEditor();
    json.value = exporting ? JSON.stringify(config(), undefined, 2) : '';
    json.readOnly = exporting;
    apply.hidden = exporting;
    transfer.hidden = false;
    json.focus();
    if (exporting) json.select();
  }
  importJson.addEventListener('click', () => showTransfer(false));
  exportJson.addEventListener('click', () => showTransfer(true));
  apply.addEventListener('click', () => {
    let result: ReturnType<typeof validateScoreShortcutConfig> = { error: INVALID_SCORE_SHORTCUT_CONFIG };
    try {
      if (json.value.length <= MAX_SCORE_SHORTCUT_JSON_LENGTH) result = validateScoreShortcutConfig(JSON.parse(json.value));
    } catch { /* Invalid JSON uses the same validation feedback as invalid shortcut fields. */ }
    if ('error' in result) {
      statusMessage = result.error;
      refresh();
      json.focus();
      return;
    }
    transfer.hidden = true;
    void save(result.config, importJson);
  });
  closeTransfer.addEventListener('click', () => { transfer.hidden = true; (json.readOnly ? exportJson : importJson).focus(); });
  close.addEventListener('click', () => element.close());
  element.addEventListener('cancel', event => {
    if (target || !transfer.hidden) {
      event.preventDefault();
      if (target) cancel.click();
      else closeTransfer.click();
    }
  });
  element.addEventListener('close', options.closed);
  refresh();
  return {
    element,
    open() { statusMessage = ''; transfer.hidden = true; clearEditor(); element.showModal(); close.focus(); },
    update() {
      if (target) { statusMessage = 'Shortcuts changed in another window. Try again.'; clearEditor(true); }
      else refresh();
    },
    translate: refresh,
  };
}
