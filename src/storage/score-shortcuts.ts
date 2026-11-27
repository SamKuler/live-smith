import { uiMessage, UiMessageError } from '../i18n/ui-message.js';
import { DEFAULT_SCORE_SHORTCUTS, validateScoreShortcutConfig, type ScoreShortcutPreferences } from '../score/shortcuts.js';
import { isMissingFileError } from './errors.js';
import { withStorageTransaction } from './persistence.js';
import { storageScopeKey } from './scope.js';
import { readStoredText, writeStoredJson } from './sqlite.js';

const key = 'live-smith-score-shortcuts.json';
type Listener = (value: ScoreShortcutPreferences) => void;
const listeners = new Map<string | symbol, Set<Listener>>();

export function subscribeScoreShortcutPreferences(directory: string, listener: Listener) {
  const scope = storageScopeKey(directory);
  const set = listeners.get(scope) ?? new Set<Listener>();
  listeners.set(scope, set);
  set.add(listener);
  return () => { set.delete(listener); if (set.size === 0) listeners.delete(scope); };
}

export async function readScoreShortcutPreferences(directory: string): Promise<ScoreShortcutPreferences> {
  let text: string;
  try { text = await readStoredText(directory, key); }
  catch (error) {
    if (isMissingFileError(error)) return { revision: 0, config: DEFAULT_SCORE_SHORTCUTS };
    throw error;
  }
  try {
    const record = JSON.parse(text);
    const result = validateScoreShortcutConfig(record?.config);
    if ('config' in result && Number.isSafeInteger(record.revision) && record.revision > 0) {
      return { revision: record.revision, config: result.config };
    }
  } catch { /* Leave an unreadable record available for recovery. */ }
  return { revision: 0, config: null };
}

export async function saveScoreShortcutPreferences(directory: string, expectedRevision: number, value: unknown, assertCurrent: () => void): Promise<void> {
  const result = validateScoreShortcutConfig(value);
  if ('error' in result) throw new UiMessageError(uiMessage(result.error));
  await withStorageTransaction(directory, async () => {
    const current = await readScoreShortcutPreferences(directory);
    if (!current.config) throw new UiMessageError(uiMessage('Saved shortcuts could not be read.'));
    if (current.revision !== expectedRevision) throw new UiMessageError(uiMessage('Shortcuts changed in another window. Try again.'));
    const next = { revision: current.revision + 1, config: result.config };
    await writeStoredJson(directory, key, next, { assertCurrent });
    for (const listener of listeners.get(storageScopeKey(directory)) ?? []) {
      try { listener(next); } catch { /* Notification failure leaves the saved preference available on reopen. */ }
    }
  });
}
