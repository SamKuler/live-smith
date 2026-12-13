import type { BassFigure } from './annotation-types.js';

// MusicXML name, keyboard spelling and printed sign.
const signs = new Map<string, [string, string]>([
  ['sharp', ['#', '♯']], ['flat', ['b', '♭']], ['natural', ['n', '♮']], ['plus', ['+', '+']],
  ['sharp-sharp', ['##', '♯♯']], ['double-sharp', ['x', '𝄪']], ['flat-flat', ['bb', '♭♭']],
  ['slash', ['/', '/']], ['back-slash', ['\\', '\\']], ['vertical', ['|', '|']],
]);
const names = new Map<string, string>([['𝄫', 'flat-flat']]);
for (const [name, spellings] of signs) for (const spelling of spellings) names.set(spelling, name);
const overstrike = /[/\\|]/u;

export function bassFigureSign(modifier: string): string {
  return signs.get(modifier)?.[1] ?? modifier;
}

function parseFigure(body: string): BassFigure | null {
  let prefix, number, suffix;
  if (body.startsWith('[')) {
    // Imported styles can use arbitrary MusicXML text in any of these three fields.
    const match = /^\[([^[\]]*)\]$/u.exec(body);
    if (!match) return null;
    const fields = match[1]!.split(':');
    if (fields.length !== 3) return null;
    try { [prefix, number, suffix] = fields.map(decodeURIComponent); }
    catch { return null; }
    if (!prefix && !number && !suffix) return null;
    if ([prefix, number, suffix].some(value => value && !value.trim())) return null;
  } else {
    const match = /^(\D*)(?:(\d+)(\D*))?$/u.exec(body);
    if (!match) return null;
    const [, before, digits, after] = match;
    prefix = before && names.get(before);
    suffix = after && names.get(after);
    if ((before && (!prefix || overstrike.test(before))) || (after && !suffix)) return null;
    number = digits;
  }
  return { ...(prefix && { prefix }), ...(number && { number }), ...(suffix && { suffix }) };
}

export function parseBassFigures(text: string): BassFigure[] | null {
  const figures: BassFigure[] = [];
  for (const token of text.trim().split(/\s+/u)) {
    if (!token) return null;
    if (token === '—') { figures.push({}); continue; }
    const extension = /_(start|continue|stop|untyped|\.)?$/u.exec(token);
    const body = token.slice(0, extension?.index);
    const figure = parseFigure(body);
    if (!figure) return null;
    if (extension) {
      const type = extension[1] ?? (body ? 'start' : 'continue');
      figure.extend = type === 'untyped' ? true : type === 'start' || type === 'continue' ? type : 'stop';
    }
    figures.push(figure);
  }
  return figures.some(row => Object.keys(row).length) ? figures : null;
}

export function formatBassFigures(figures: readonly BassFigure[]): string {
  return figures.map(({ prefix, number, suffix, extend }) => {
    const before = prefix && signs.get(prefix)?.[0], after = suffix && signs.get(suffix)?.[0];
    const literal = (prefix && (!before || overstrike.test(before))) || (number && !/^\d+$/u.test(number)) || (suffix && (!number || !after));
    const body = literal ? '[' + [prefix, number, suffix].map(value => value?.replace(/[\s%:[\]]/gu, encodeURIComponent)).join(':') + ']'
      : (before ?? '') + (number ?? '') + (after ?? '');
    if (!extend) return body || '—';
    if (extend === true) return body + '_untyped';
    if (extend === 'stop') return body + '_.';
    return body + (extend === (body ? 'start' : 'continue') ? '_' : '_' + extend);
  }).join(' ');
}
