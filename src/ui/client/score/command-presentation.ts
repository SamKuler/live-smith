type ScoreShortcut = { key: string; primary?: true; shift?: true };

export const SCORE_COMMANDS = {
  undo: { label: 'Undo', shortcuts: [{ key: 'Z', primary: true }] },
  redo: { label: 'Redo', shortcuts: [{ key: 'Z', primary: true, shift: true }] },
  cut: { label: 'Cut', shortcuts: [{ key: 'X', primary: true }] },
  copy: { label: 'Copy', shortcuts: [{ key: 'C', primary: true }] },
  paste: { label: 'Paste', shortcuts: [{ key: 'V', primary: true }] },
  selectAll: { label: 'Select all', shortcuts: [{ key: 'A', primary: true }] },
  delete: { label: 'Delete', shortcuts: [{ key: 'Delete' }, { key: 'Backspace' }] },
  noteInput: { label: 'Note input', shortcuts: [{ key: 'N' }] },
  endInput: { label: 'End note input', shortcuts: [{ key: 'Escape' }] },
  enterNote: { label: 'Insert note', shortcuts: [{ key: 'Enter' }] },
  transposeUp: { label: 'Transpose up a semitone', shortcuts: [{ key: 'ArrowUp' }] },
  transposeDown: { label: 'Transpose down a semitone', shortcuts: [{ key: 'ArrowDown' }] },
  octaveUp: { label: 'Transpose up an octave', shortcuts: [{ key: 'ArrowUp', shift: true }] },
  octaveDown: { label: 'Transpose down an octave', shortcuts: [{ key: 'ArrowDown', shift: true }] },
} as const satisfies Record<string, { label: string; shortcuts: readonly ScoreShortcut[] }>;

export type ScoreCommandId = keyof typeof SCORE_COMMANDS;
export type ScoreShortcutPlatform = 'mac' | 'windows';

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
  button.setAttribute('aria-keyshortcuts', ariaKeyShortcuts);
  button.replaceChildren(text, hint);
  return text;
}

const shortcutGroups: readonly { label: string; commands: readonly ScoreCommandId[] }[] = [
  { label: 'Input', commands: ['noteInput', 'endInput', 'enterNote'] },
  { label: 'Edit', commands: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'delete', 'transposeUp', 'transposeDown', 'octaveUp', 'octaveDown'] },
];

export function createScoreShortcutHelp(platform = shortcutPlatform()) {
  const element = document.createElement('section');
  element.className = 'score-shortcut-help';
  const title = document.createElement('h2');
  setLabel(title, 'Keyboard shortcuts');
  element.append(title);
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
      keys.textContent = spokenShortcut;
      description.append(keys);
      list.append(term, description);
    }
    element.append(heading, list);
  }
  return element;
}
