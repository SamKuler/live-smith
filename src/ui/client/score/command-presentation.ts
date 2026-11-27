type ScoreShortcut = { key: string; primary?: true; shift?: true };

export const SCORE_COMMANDS = {
  undo: { label: 'Undo', shortcuts: [{ key: 'Z', primary: true }] },
  redo: { label: 'Redo', shortcuts: [{ key: 'Z', primary: true, shift: true }] },
  cut: { label: 'Cut', shortcuts: [{ key: 'X', primary: true }] },
  copy: { label: 'Copy', shortcuts: [{ key: 'C', primary: true }] },
  paste: { label: 'Paste', shortcuts: [{ key: 'V', primary: true }] },
  selectAll: { label: 'Select all', shortcuts: [{ key: 'A', primary: true }] },
  findNotes: { label: 'Find notes…', shortcuts: [{ key: 'F', primary: true }] },
  findCommands: { label: 'Find command…', shortcuts: [{ key: 'P', primary: true, shift: true }] },
  delete: { label: 'Delete', shortcuts: [{ key: 'Delete' }, { key: 'Backspace' }] },
  noteInput: { label: 'Note input', shortcuts: [{ key: 'N' }] },
  insertMode: { label: 'Insert mode', shortcuts: [{ key: 'I' }] },
  endInput: { label: 'End note input', shortcuts: [{ key: 'Escape' }] },
  enterNote: { label: 'Insert note', shortcuts: [{ key: 'Enter' }] },
  transposeUp: { label: 'Transpose up a semitone', shortcuts: [{ key: 'ArrowUp' }] },
  transposeDown: { label: 'Transpose down a semitone', shortcuts: [{ key: 'ArrowDown' }] },
  octaveUp: { label: 'Transpose up an octave', shortcuts: [{ key: 'ArrowUp', shift: true }] },
  octaveDown: { label: 'Transpose down an octave', shortcuts: [{ key: 'ArrowDown', shift: true }] },
} as const satisfies Record<string, { label: string; shortcuts: readonly ScoreShortcut[] }>;

export type ScoreCommandId = keyof typeof SCORE_COMMANDS;
export type ScoreShortcutPlatform = 'mac' | 'windows';

export function matchesScoreShortcut(event: KeyboardEvent, id: ScoreCommandId) {
  const shortcuts: readonly ScoreShortcut[] = SCORE_COMMANDS[id].shortcuts;
  return !event.altKey && shortcuts.some(({ key, primary, shift }) =>
    event.key.toLowerCase() === key.toLowerCase()
    && (event.metaKey || event.ctrlKey) === !!primary && event.shiftKey === !!shift);
}

const keyLabels: Readonly<Record<string, { visual: string; spoken: string }>> = {
  ArrowUp: { visual: '↑', spoken: 'Up Arrow' },
  ArrowDown: { visual: '↓', spoken: 'Down Arrow' },
  Escape: { visual: 'Esc', spoken: 'Escape' },
};

function shortcutPlatform(): ScoreShortcutPlatform {
  return /Mac/i.test(navigator.platform || navigator.userAgent) ? 'mac' : 'windows';
}

export function scoreCommandPresentation(id: ScoreCommandId, platform = shortcutPlatform()) {
  const command: { label: string; shortcuts: readonly ScoreShortcut[] } = SCORE_COMMANDS[id];
  const mac = platform === 'mac';
  const keys = command.shortcuts.map(({ key, primary, shift }) => {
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
export function decorateScoreCommand(button: HTMLButtonElement, id: ScoreCommandId, platform = shortcutPlatform()) {
  const { label, shortcut, ariaKeyShortcuts } = scoreCommandPresentation(id, platform);
  const text = document.createElement('span');
  setLabel(text, label);
  const hint = document.createElement('kbd');
  hint.className = 'score-command-shortcut';
  hint.textContent = shortcut;
  hint.setAttribute('aria-hidden', 'true');
  delete button.dataset.label;
  button.classList.add('score-command');
  button.dataset.scoreCommand = id;
  button.setAttribute('aria-keyshortcuts', ariaKeyShortcuts);
  button.replaceChildren(text, hint);
  return text;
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
  const gestures: { label: string; rows: readonly (readonly [string, string])[] }[] = [
    { label: 'During note input', rows: [
      ['Enter a pitch by letter', 'A–G'], ['Move the input caret', 'Left / Right Arrow'], ['Change the pending pitch', 'Up / Down Arrow'],
      ['Change the pending octave', 'Shift+Up / Down Arrow'], ['Move to the beginning or end', 'Home / End'],
    ] },
    { label: 'Selecting on the score', rows: [
      ['Select a note or symbol', 'Click'], ['Add or remove from the selection', platform === 'mac' ? 'Command+Click' : 'Ctrl+Click'],
      ['Select a range', 'Shift+Click'], ['Focus the next or previous item', 'Left / Right Arrow'], ['Select the focused item', 'Enter / Space'],
      ['Move selected notes', 'Drag'], ['Copy selected notes', platform === 'mac' ? 'Option+Drag' : 'Alt+Drag'],
    ] },
  ];
  for (const group of gestures) {
    const heading = document.createElement('h3'); setLabel(heading, group.label); const list = document.createElement('dl');
    for (const [label, shortcut] of group.rows) {
      const term = document.createElement('dt'), description = document.createElement('dd'), keys = document.createElement('kbd');
      setLabel(term, label); setLabel(keys, shortcut); description.append(keys); list.append(term, description);
    }
    element.append(heading, list);
  }
  const clipboard = document.createElement('p'); setLabel(clipboard, 'Open a source score to cut, copy or paste notes.'); element.append(clipboard);
  translateScoreShortcutHelp(element, platform);
  return element;
}

export function translateScoreShortcutHelp(element: HTMLElement, platform = shortcutPlatform()) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  for (const keys of element.querySelectorAll<HTMLElement>('[data-score-shortcut]')) {
    keys.textContent = scoreCommandPresentation(keys.dataset.scoreShortcut as ScoreCommandId, platform).spokenShortcut
      .replaceAll('Up Arrow', t('Up Arrow')).replaceAll('Down Arrow', t('Down Arrow'));
  }
}
