import assert from 'node:assert/strict';
import test from 'node:test';
import { indexMusicXml } from '../../src/score/index.js';
import { indexScoreTies, tiedNotes } from '../../src/score/ties.js';
import { parseMusicXml } from '../../src/score/xml.js';

function note(id: string, tie: string, options: { voice?: string; staff?: number; duration?: number; number?: number; pitch?: string } = {}) {
  return `<note id="${id}"><pitch><step>${options.pitch ?? 'C'}</step><octave>4</octave></pitch><duration>${options.duration ?? 1}</duration><voice>${options.voice ?? '1'}</voice><type>quarter</type><staff>${options.staff ?? 1}</staff>${tie ? `<notations><tied type="${tie}" number="${options.number ?? 1}"/></notations>` : ''}</note>`;
}
function index(content: string) {
  return indexMusicXml(parseMusicXml(`<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves></attributes>${content}</measure></part></score-partwise>`));
}
const ids = (notes: readonly { view: { id: string } }[]) => notes.map(note => note.view.id).sort();
const backup = (duration: number) => `<backup><duration>${duration}</duration></backup>`;

test('canonical tie groups distinguish voices and tie numbers while allowing a chain to cross staves', () => {
  const score = index(note('a', 'start') + note('b', 'stop', { staff: 2 }) + backup(2)
    + note('voice-a', 'start', { voice: 'two' }) + note('voice-b', 'stop', { voice: 'two' }) + backup(2)
    + note('number-a', 'start', { number: 2 }) + note('number-b', 'stop', { number: 2 }));
  const ties = indexScoreTies(score.notes.values());
  assert.deepEqual(ids(ties.groups.get('b')!), ['a', 'b']);
  assert.deepEqual(ids(ties.groups.get('voice-a')!), ['voice-a', 'voice-b']);
  assert.deepEqual(ids(ties.groups.get('number-b')!), ['number-a', 'number-b']);
  assert.equal(ties.ambiguous.size, 0);
  assert.deepEqual(ids(tiedNotes(score.notes.get('b')!, score.notes.values())), ['a', 'b']);
});

test('overlapping equal pitches join only at exact continuous tie boundaries', () => {
  const score = index(note('a', 'start', { duration: 2 }) + note('b', 'stop') + backup(2)
    + note('overlap-a', 'start', { duration: 2 }) + note('overlap-b', 'stop'));
  const ties = indexScoreTies(score.notes.values());
  assert.deepEqual(ids(ties.groups.get('a')!), ['a', 'b']);
  assert.deepEqual(ids(ties.groups.get('overlap-b')!), ['overlap-a', 'overlap-b']);
});

test('ambiguous unison boundaries stay independent for display and reject edits from every connected segment', () => {
  const score = index(note('a', 'start') + note('b', 'stop') + backup(2) + note('duplicate', 'start')
    + note('safe', '', { pitch: 'D' }));
  const ties = indexScoreTies(score.notes.values());
  for (const id of ['a', 'b', 'duplicate']) {
    assert.deepEqual(ids(ties.groups.get(id)!), [id]); assert.ok(ties.ambiguous.has(id));
    assert.throws(() => tiedNotes(score.notes.get(id)!, score.notes.values()), /ambiguous/);
  }
  assert.deepEqual(ids(ties.groups.get('safe')!), ['safe']); assert.equal(ties.ambiguous.has('safe'), false);
});
