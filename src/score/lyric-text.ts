import { uiMessage } from '../i18n/ui-message.js';
import type { Syllabic } from './annotation-types.js';
import { ScoreError } from './types.js';

export type LyricToken = { text: string; syllabic: Syllabic } | { extend: true };

/** Whitespace separates words unless quoted with a backslash. Hyphens divide a word into written syllables. */
export function lyricTokens(source: string, verse: string): LyricToken[] {
  const result: LyricToken[] = [];
  let parts: string[] = [], unit = '', underscore = false;
  const invalid = (at: number) => { throw new ScoreError('invalid-edit', uiMessage('Verse {verse}, character {character}: check the lyric separator or escape.',{verse,character:at+1})); };
  function finish(at: number) {
    if (!unit) { if (parts.length) invalid(at - 1); return; }
    if (underscore && unit === '_' && !parts.length) {
      if (!result.length) invalid(at - 1);
      result.push({ extend: true });
    } else {
      parts.push(unit);
      for (const [i, text] of parts.entries()) result.push({ text, syllabic: parts.length === 1 ? 'single' : i === 0 ? 'begin' : i === parts.length - 1 ? 'end' : 'middle' });
    }
    parts = []; unit = ''; underscore = false;
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === '\\') {
      const next = source[++i];
      if (!next || !/^[\s_\\-]$/u.test(next)) invalid(i - 1);
      unit += next; underscore = false;
    } else if (/\s/u.test(c)) finish(i);
    else if (c === '-') {
      if (!unit) invalid(i);
      parts.push(unit); unit = ''; underscore = false;
    } else { underscore = c === '_' && !unit; unit += c; }
  }
  finish(source.length);
  if (!result.length) throw new ScoreError('invalid-edit', uiMessage('Enter text for verse {verse}.',{verse}));
  return result;
}
