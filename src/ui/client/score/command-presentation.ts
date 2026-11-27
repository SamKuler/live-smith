import { DEFAULT_SCORE_SHORTCUTS, SCORE_COMMANDS, scoreFocusedItemSelectionKeys, scoreShortcuts, type ScoreCommandId, type ScoreShortcutConfig } from '../../../score/shortcuts.js';
export type { ScoreCommandId } from '../../../score/shortcuts.js';
export type ScoreShortcutPlatform = 'mac' | 'windows';

const keyLabels: Readonly<Record<string, { visual: string; spoken: string }>> = {
  ArrowUp: { visual: '↑', spoken: 'Up Arrow' },
  ArrowDown: { visual: '↓', spoken: 'Down Arrow' },
  Escape: { visual: 'Esc', spoken: 'Escape' },
};

function shortcutPlatform(): ScoreShortcutPlatform {
  return /Mac/i.test(navigator.platform || navigator.userAgent) ? 'mac' : 'windows';
}

export function scoreCommandPresentation(id: ScoreCommandId, platform = shortcutPlatform(), config = DEFAULT_SCORE_SHORTCUTS) {
  const command = SCORE_COMMANDS[id];
  const mac = platform === 'mac';
  const keys = scoreShortcuts(config, id).map(({ key, primary, shift }) => {
    const names = keyLabels[key] ?? { visual: key, spoken: key };
    const primaryKey = primary ? mac ? 'Command+' : 'Ctrl+' : '';
    const shiftKey = shift ? 'Shift+' : '';
    const visual = mac ? `${shift ? '⇧' : ''}${primary ? '⌘' : ''}${names.visual}`
      : `${primaryKey}${shiftKey}${names.visual}`;
    const prefixes = primary ? mac ? ['Meta+', 'Control+'] : ['Control+', 'Meta+'] : [''];
    return { visual, spoken: `${primaryKey}${shiftKey}${names.spoken}`, aria: prefixes.map(prefix => `${prefix}${shiftKey}${key}`) };
  });
  return {
    label: command.label,
    shortcut: keys.map(key => key.visual).join(' / '),
    spokenShortcut: keys.map(key => key.spoken).join(' / '),
    ariaKeyShortcuts: keys.flatMap(key => key.aria).join(' '),
  };
}

function setLabel(element: HTMLElement, label: string) {
  element.dataset.label = label;
  element.textContent = window.LiveSmithI18n?.t(label) ?? label;
}

/** Keep the text label separately translatable inside a command button. */
export function decorateScoreCommand(button: HTMLButtonElement, id: ScoreCommandId, platform = shortcutPlatform(), config = DEFAULT_SCORE_SHORTCUTS) {
  const presentation = scoreCommandPresentation(id, platform, config);
  const text = document.createElement('span');
  setLabel(text, presentation.label);
  const hint = document.createElement('kbd');
  hint.className = 'score-command-shortcut';
  hint.setAttribute('aria-hidden', 'true');
  delete button.dataset.label;
  button.classList.add('score-command');
  button.dataset.scoreCommand = id;
  button.replaceChildren(text, hint);
  updateScoreCommandShortcut(button, presentation);
  return text;
}

export function updateScoreCommandShortcut(button: HTMLButtonElement, presentation: ReturnType<typeof scoreCommandPresentation>) {
  const hint = button.querySelector<HTMLElement>('.score-command-shortcut');
  if (hint) {
    hint.textContent = presentation.shortcut;
    hint.hidden = !presentation.shortcut;
  }
  if (presentation.ariaKeyShortcuts) button.setAttribute('aria-keyshortcuts', presentation.ariaKeyShortcuts);
  else button.removeAttribute('aria-keyshortcuts');
}

function localizedScoreShortcut(presentation: ReturnType<typeof scoreCommandPresentation>) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  return presentation.spokenShortcut.replaceAll('Up Arrow', t('Up Arrow')).replaceAll('Down Arrow', t('Down Arrow'));
}

const shortcutGroups: readonly { label: string; commands: readonly ScoreCommandId[] }[] = [
  { label: 'Input', commands: ['noteInput', 'insertMode', 'endInput', 'enterNote'] },
  { label: 'Edit', commands: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'findNotes', 'delete', 'transposeUp', 'transposeDown', 'octaveUp', 'octaveDown'] },
  { label: 'Help', commands: ['findCommands'] },
];

export function createScoreShortcutHelp(platform = shortcutPlatform()) {
  const element = document.createElement('section');
  element.className = 'score-shortcut-help';
  const title = document.createElement('h2');
  setLabel(title, 'Keyboard shortcuts');
  element.append(title);
  const focus = document.createElement('p'); setLabel(focus, 'Use these shortcuts while the score has keyboard focus.'); element.append(focus);
  for (const group of shortcutGroups) {
    const heading = document.createElement('h3');
    setLabel(heading, group.label);
    const list = document.createElement('dl');
    for (const id of group.commands) {
      const { label, spokenShortcut } = scoreCommandPresentation(id, platform);
      const term = document.createElement('dt');
      setLabel(term, label);
      const description = document.createElement('dd');
      const keys = document.createElement('kbd');
      keys.dataset.scoreShortcut = id;
      keys.textContent = spokenShortcut;
      description.append(keys);
      list.append(term, description);
    }
    element.append(heading, list);
  }
  const gestures: { label: string; rows: readonly (readonly [string, string?])[] }[] = [
    { label: 'During note input', rows: [
      ['Enter a pitch by letter', 'A–G'], ['Move the input caret', 'Left / Right Arrow'], ['Change the pending pitch', 'Up / Down Arrow'],
      ['Change the pending octave', 'Shift+Up / Down Arrow'], ['Move to the beginning or end', 'Home / End'],
    ] },
    { label: 'Selecting on the score', rows: [
      ['Select a note or symbol', 'Click'], ['Add or remove from the selection', platform === 'mac' ? 'Command+Click' : 'Ctrl+Click'],
      ['Select a range', 'Shift+Click'], ['Focus the next or previous item', 'Left / Right Arrow'], ['Select the focused item'],
      ['Move selected notes', 'Drag'], ['Copy selected notes', platform === 'mac' ? 'Option+Drag' : 'Alt+Drag'],
    ] },
  ];
  for (const group of gestures) {
    const heading = document.createElement('h3'); setLabel(heading, group.label); const list = document.createElement('dl');
    for (const [label, shortcut] of group.rows) {
      const term = document.createElement('dt'), description = document.createElement('dd'), keys = document.createElement('kbd');
      setLabel(term, label);
      if (shortcut === undefined) keys.dataset.focusedItemShortcut = '';
      else setLabel(keys, shortcut);
      description.append(keys); list.append(term, description);
    }
    element.append(heading, list);
  }
  const clipboard = document.createElement('p'); setLabel(clipboard, 'Open a source score to cut, copy or paste notes.'); element.append(clipboard);
  translateScoreShortcutHelp(element, platform);
  return element;
}

export function translateScoreShortcutHelp(element: HTMLElement, platform = shortcutPlatform(), config: ScoreShortcutConfig = DEFAULT_SCORE_SHORTCUTS) {
  for (const keys of element.querySelectorAll<HTMLElement>('[data-score-shortcut]')) {
    keys.textContent = localizedScoreShortcut(scoreCommandPresentation(keys.dataset.scoreShortcut as ScoreCommandId, platform, config))
      || (window.LiveSmithI18n?.t('Unassigned') ?? 'Unassigned');
  }
  const focusedKeys = element.querySelector<HTMLElement>('[data-focused-item-shortcut]')!;
  const selectionKeys = scoreFocusedItemSelectionKeys(config).map(key => key === ' ' ? 'Space' : key).join(' / ');
  focusedKeys.textContent = window.LiveSmithI18n?.t(selectionKeys) ?? selectionKeys;
}
