export type ScoreShortcut = { key: string; primary?: true; shift?: true };

export const SCORE_COMMANDS = {
  undo: { label: 'Undo', shortcuts: [{ key: 'Z', primary: true }] },
  redo: { label: 'Redo', shortcuts: [{ key: 'Z', primary: true, shift: true }] },
  cut: { label: 'Cut', shortcuts: [{ key: 'X', primary: true }] },
  copy: { label: 'Copy', shortcuts: [{ key: 'C', primary: true }] },
  paste: { label: 'Paste', shortcuts: [{ key: 'V', primary: true }] },
  swapVoices: { label: 'Swap voices…', shortcuts: [] },
  selectAll: { label: 'Select all', shortcuts: [{ key: 'A', primary: true }] },
  findNotes: { label: 'Find notes…', shortcuts: [{ key: 'F', primary: true }] },
  findCommands: { label: 'Find command…', shortcuts: [{ key: 'P', primary: true, shift: true }] },
  delete: { label: 'Delete', shortcuts: [{ key: 'Delete' }, { key: 'Backspace' }] },
  noteInput: { label: 'Note input', shortcuts: [{ key: 'N' }] },
  insertMode: { label: 'Insert mode', shortcuts: [{ key: 'I' }] },
  endInput: { label: 'End note input', entryOnly: true, shortcuts: [{ key: 'Escape' }] },
  enterNote: { label: 'Insert note', entryOnly: true, shortcuts: [{ key: 'Enter' }] },
  transposeUp: { label: 'Transpose up a semitone', shortcuts: [{ key: 'ArrowUp' }] },
  transposeDown: { label: 'Transpose down a semitone', shortcuts: [{ key: 'ArrowDown' }] },
  octaveUp: { label: 'Transpose up an octave', shortcuts: [{ key: 'ArrowUp', shift: true }] },
  octaveDown: { label: 'Transpose down an octave', shortcuts: [{ key: 'ArrowDown', shift: true }] },
} as const satisfies Record<string, { label: string; shortcuts: readonly ScoreShortcut[]; entryOnly?: true }>;

export type ScoreCommandId = keyof typeof SCORE_COMMANDS;
const commands = Object.keys(SCORE_COMMANDS) as ScoreCommandId[];
export interface ScoreShortcutConfig {
  version: 1;
  overrides: Partial<Record<ScoreCommandId, readonly ScoreShortcut[]>>;
}
export interface ScoreShortcutPreferences {
  revision: number;
  config: ScoreShortcutConfig | null;
}
export const DEFAULT_SCORE_SHORTCUTS: ScoreShortcutConfig = { version: 1, overrides: {} };
export const MAX_SCORE_SHORTCUT_JSON_LENGTH = 8192;

export const INVALID_SCORE_SHORTCUT_CONFIG = 'Choose a valid shortcut configuration.';
const defaultChords: readonly ScoreShortcut[] = commands.flatMap(id => [...SCORE_COMMANDS[id].shortcuts]);

function sameShortcut(left: ScoreShortcut, right: ScoreShortcut) {
  return left.key === right.key && left.primary === right.primary && left.shift === right.shift;
}

function supportedScoreShortcut(shortcut: ScoreShortcut) {
  // Preserve the existing chords. Custom keys leave pitch entry, focus navigation and system shortcuts available.
  return defaultChords.some(chord => sameShortcut(chord, shortcut))
    || !shortcut.primary && (/^[H-Z]$/.test(shortcut.key) || !shortcut.shift && /^[0-9]$/.test(shortcut.key));
}

export function isScoreEntryNavigationKey(key: string) {
  return ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key);
}

export function scoreShortcutContextError(command: ScoreCommandId, shortcut: ScoreShortcut) {
  if ('entryOnly' in SCORE_COMMANDS[command] && !shortcut.primary && isScoreEntryNavigationKey(shortcut.key)) {
    return 'This shortcut is reserved for note input navigation.';
  }
}

export function scoreShortcuts(config: ScoreShortcutConfig, command: ScoreCommandId): readonly ScoreShortcut[] {
  return config.overrides[command] ?? SCORE_COMMANDS[command].shortcuts;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseShortcut(value: unknown): ScoreShortcut | undefined {
  const input = object(value);
  if (!input || !Object.hasOwn(input, 'key') || typeof input.key !== 'string'
    || Object.keys(input).some(key => !['key', 'primary', 'shift'].includes(key))) return;
  const primary = Object.hasOwn(input, 'primary'), shift = Object.hasOwn(input, 'shift');
  if (primary && input.primary !== true || shift && input.shift !== true) return;
  const shortcut: ScoreShortcut = { key: input.key, ...(primary ? { primary: true } : {}), ...(shift ? { shift: true } : {}) };
  if (supportedScoreShortcut(shortcut)) return shortcut;
}

function recordOverride(overrides: ScoreShortcutConfig['overrides'], id: ScoreCommandId, shortcuts: readonly ScoreShortcut[]) {
  const defaults = SCORE_COMMANDS[id].shortcuts as readonly ScoreShortcut[];
  if (defaults.length === shortcuts.length && defaults.every((key, i) => sameShortcut(key, shortcuts[i]!))) delete overrides[id];
  else overrides[id] = shortcuts;
}

/** Verify the whole effective map before any saved preference is replaced. */
export function validateScoreShortcutConfig(value: unknown): { config: ScoreShortcutConfig } | { error: string } {
  const input = object(value), overrides = object(input?.overrides);
  const invalid = { error: INVALID_SCORE_SHORTCUT_CONFIG };
  if (input?.version !== 1 || !overrides || Object.keys(input).length !== 2
    || Object.keys(overrides).some(id => !Object.hasOwn(SCORE_COMMANDS, id))) return invalid;
  const config: ScoreShortcutConfig = { version: 1, overrides: {} };
  const assigned: ScoreShortcut[] = [];
  for (const id of commands) {
    const raw = Object.hasOwn(overrides, id) ? overrides[id] : SCORE_COMMANDS[id].shortcuts;
    if (!Array.isArray(raw) || raw.length > Math.max(1, SCORE_COMMANDS[id].shortcuts.length)) return invalid;
    const shortcuts: ScoreShortcut[] = [];
    for (const item of raw) {
      const shortcut = parseShortcut(item);
      if (!shortcut) return invalid;
      const error = scoreShortcutContextError(id, shortcut);
      if (error) return { error };
      if (assigned.some(binding => sameShortcut(binding, shortcut))) return invalid;
      assigned.push(shortcut);
      shortcuts.push(shortcut);
    }
    recordOverride(config.overrides, id, shortcuts);
  }
  return { config };
}

export function changeScoreShortcut(config: ScoreShortcutConfig, target: ScoreCommandId, shortcut?: ScoreShortcut) {
  const replacement: readonly ScoreShortcut[] = shortcut ? [shortcut] : SCORE_COMMANDS[target].shortcuts;
  const next: ScoreShortcutConfig = { version: 1, overrides: { ...config.overrides } };
  const conflicts: ScoreCommandId[] = [];
  for (const id of commands) {
    if (id === target) continue;
    const current = scoreShortcuts(config, id);
    const keep = current.filter(key => !replacement.some(binding => sameShortcut(binding, key)));
    if (keep.length === current.length) continue;
    conflicts.push(id);
    recordOverride(next.overrides, id, keep);
  }
  recordOverride(next.overrides, target, replacement);
  return { next, conflicts };
}

export function scoreShortcutFromEvent(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey'>): ScoreShortcut | undefined {
  if (event.altKey) return;
  const key = /^[a-z]$/i.test(event.key) ? event.key.toUpperCase() : event.key;
  const shortcut: ScoreShortcut = { key, ...(event.metaKey || event.ctrlKey ? { primary: true } : {}), ...(event.shiftKey ? { shift: true } : {}) };
  if (supportedScoreShortcut(shortcut)) return shortcut;
}

function commandForShortcut(config: ScoreShortcutConfig, shortcut: ScoreShortcut) {
  return commands.find(id => scoreShortcuts(config, id).some(binding => sameShortcut(binding, shortcut)));
}

export function scoreShortcutCommand(event: KeyboardEvent, config: ScoreShortcutConfig): ScoreCommandId | undefined {
  const key = scoreShortcutFromEvent(event);
  return key && commandForShortcut(config, key);
}

const focusedItemKeys = ['Enter', ' '];

export function selectsFocusedScoreItem(key: string, command: ScoreCommandId | undefined) {
  return focusedItemKeys.includes(key) && (!command || command === 'enterNote');
}

export function scoreFocusedItemSelectionKeys(config: ScoreShortcutConfig) {
  return focusedItemKeys.filter(key => selectsFocusedScoreItem(key, commandForShortcut(config, { key })));
}
