import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { importScoreDocument } from '../../src/score/document.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { exportScoreMidi, projectXmlPlayback } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';

const note = (value: number, duration = 1, attributes = '', body = '') => `<note id="n${value}" ${attributes}><pitch><step>C</step><alter>${value - 1}</alter><octave>4</octave></pitch><duration>${duration}</duration>${body}</note>`;
const forward = '<barline location="left"><repeat direction="forward"/></barline>';
const back = (extra = '') => `<barline><repeat direction="backward" ${extra}/></barline>`;
const ending = (number: number, type = 'start') => `<barline${type === 'start' ? ' location="left"' : ''}><ending number="${number}" type="${type}"/></barline>`;
function score(bars: string[]) {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">${bars.map((body, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions></attributes>'}${body}</measure>`).join('')}</part></score-partwise>`);
}
function sound(attributes: string, direction = false) { return direction ? `<direction><direction-type><words>nav</words></direction-type><sound ${attributes}/></direction>` : `<sound ${attributes}/>`; }
async function performance(document: ScoreDocument) {
  const original = JSON.stringify(document), midi = parseMidiPerformance(await exportScoreMidi(document));
  assert.equal(JSON.stringify(document), original);
  const ppq = midi.ticksPerQuarterNote;
  return { path: performanceNotes(midi).map(value => value.pitch - 59), notes: performanceNotes(midi).map(value => [value.pitch - 59, value.startTick / ppq, value.endTick / ppq]), end: Math.max(...midi.tracks.map(track => track.events.at(-1)!.tick / ppq)), midi };
}
for (const direction of [false, true]) {
  test(`D.C. al Fine follows the return region using ${direction ? 'direction' : 'measure'} sound`, async () => {
    const document = score([note(1), note(2) + sound('fine="yes"', direction), note(3) + sound('dacapo="yes"', direction)]);
    const result = await performance(document); assert.deepEqual(result.path, [1, 2, 3, 1, 2]); assert.equal(result.end, 5);
  });
  test(`D.S. al Coda follows exact named targets using ${direction ? 'direction' : 'measure'} sound`, async () => {
    const result = await performance(score([note(1), sound('segno="Verse"', direction) + note(2), note(3) + sound('tocoda="Finale"', direction), note(4) + sound('dalsegno="Verse"', direction), note(5), sound('coda="Finale"', direction) + note(6)]));
    assert.deepEqual(result.path, [1, 2, 3, 4, 2, 3, 6]); assert.equal(result.end, 7);
  });
}
for (const pass of [1, 2]) test(`explicit ToCoda time-only=${pass} controls the first and returned route`, async () => {
  const result = await performance(score([note(1), note(2) + sound(`tocoda="Z" time-only="${pass}"`), note(3) + sound('dacapo="yes"'), note(4), sound('coda="Z"') + note(5)]));
  assert.deepEqual(result.path, pass === 1 ? [1, 2, 5] : [1, 2, 3, 1, 2, 5]);
});
for (const after of ['no', 'yes']) test(`after-jump=${after} selects local repeat reentry`, async () => {
  const result = await performance(score([forward + note(1), note(2) + back(`after-jump="${after}"`), note(3) + sound('fine="yes"'), note(4) + sound('dacapo="yes"')]));
  assert.deepEqual(result.path, after === 'yes' ? [1, 2, 1, 2, 3, 4, 1, 2, 1, 2, 3] : [1, 2, 1, 2, 3, 4, 1, 2, 3]);
});
test('nested ending ownership resets the inner repeat on each outer visit', async () => {
  const result = await performance(score([forward + note(1), forward + note(2), ending(1) + note(3) + ending(1, 'stop') + back(), ending(2) + note(4) + ending(2, 'stop'), ending(1) + note(5) + ending(1, 'stop') + back(), ending(2) + note(6) + ending(2, 'stop'), note(7)]));
  assert.deepEqual(result.path, [1, 2, 3, 2, 4, 5, 1, 2, 3, 2, 4, 6, 7]);
});
test('midbar fractional targets cut notes and stop at Fine', async () => {
  const document = score(['<attributes><divisions>3</divisions></attributes>' + sound('segno="A"') .replace('/>', '><offset>1</offset></sound>') + sound('fine="yes"').replace('/>', '><offset>5</offset></sound>') + sound('dalsegno="A"').replace('/>', '><offset>8</offset></sound>') + note(1, 12)]);
  const played = await projectXmlPlayback(document, 'P', new Set());
  assert.deepEqual(played.map(value => [value.start.toFraction(), value.end.toFraction()]), [['0', '8/3'], ['8/3', '4']]);
  assert.equal((await performance(document)).end, 4);
});
test('Fine discards unreachable author controls and retains its exact endpoint', async () => {
  const document = score([note(1) + sound('fine="yes"'), note(2) + sound('tempo="30"')]);
  const { path, end, midi } = await performance(document); assert.deepEqual(path, [1]); assert.equal(end, 1);
  assert.equal(midi.tracks.flatMap(track => track.events).some(event => event.kind === 'meta' && event.metaType === 0x51 && Buffer.from(event.dataBase64, 'base64').readUIntBE(0, 3) === 2000000), false);
});

test('local note and controller conditions stay separate from the enclosing ToCoda region', async () => {
  const document = score([forward + sound('damper-pedal="yes" dynamics="100" time-only="2"') + note(1, 1, 'time-only="2"'), note(2) + sound('tocoda="Z"') + back(), note(3) + sound('dacapo="yes"'), note(4), sound('coda="Z"') + note(5)]);
  const result = await performance(document);
  assert.deepEqual(result.path, [2, 1, 2, 3, 1, 2, 5]);
  assert.deepEqual(performanceNotes(result.midi).filter(value => value.pitch === 60).map(value => [value.startTick / result.midi.ticksPerQuarterNote, value.velocity]), [[2, 90], [5, 90]]);
});
test('named targets use their full case-sensitive token with whitespace collapsed', async () => {
  const document = score([sound('segno="  Verse   A  "') + note(1), sound('segno="Verse B"') + note(2), sound('segno="Verse C"') + note(3) + sound('fine="yes"'), note(4) + sound('dalsegno="Verse A"')]);
  assert.deepEqual((await performance(document)).path, [1, 2, 3, 4, 1, 2, 3]);
});
test('identical cross-part targets keep all notes at their shared entry despite different XML entry counts', async () => {
  const left = score([sound('segno="A"') + note(1), note(2) + sound('dalsegno="A"')]);
  const xml = left.xml.replace('</part-list>', '<score-part id="Q"><part-name>Other</part-name></score-part></part-list>').replace('</score-partwise>', '<part id="Q"><measure number="1"><attributes><divisions>1</divisions></attributes><direction><direction-type><words>label</words></direction-type></direction><sound segno="A"/><note id="q"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note></measure><measure number="2"><forward><duration>1</duration></forward><sound dalsegno="A"/></measure></part></score-partwise>');
  for (const source of [xml, xml.replace(/(<part id="P">[\s\S]*?<\/part>)(<part id="Q">[\s\S]*?<\/part>)/u, '$2$1')]) {
    const result = await performance(importScoreDocument(source));
    assert.deepEqual(result.notes.filter(value => value[0] === 5), [[5, 0, 1], [5, 2, 3]]);
  }
});
test('a standalone forward-repeat sound participates in the canonical repeat scope', async () => {
  assert.deepEqual((await performance(score([sound('forward-repeat="yes"') + note(1), note(2) + back()]))).path, [1, 2, 1, 2]);
});
test('a numeric Fine overrides the final event duration and preserves the complete original XML', async () => {
  const document = score([note(1) + sound('fine="3.5"')]), before = JSON.stringify(document);
  const performed = await performance(document);
  assert.deepEqual(performed.path,[1]); assert.equal(performed.end,3.5);
  assert.equal(JSON.stringify(document),before);
  const missing = score([note(1) + sound('dalsegno="missing"')]), original = JSON.stringify(missing);
  await assert.rejects(exportScoreMidi(missing),/matching named target/u);
  assert.equal(JSON.stringify(missing),original);
});

test('a repeated shared target restores and emits entry controls independently of part order', async () => {
  const first = score([sound('segno="A" damper-pedal="yes"') + note(1), sound('damper-pedal="no"') + note(2) + sound('dalsegno="A"')]);
  const other = `<part id="Q"><measure number="1"><attributes><divisions>1</divisions></attributes>${'<direction><direction-type><words>label</words></direction-type></direction>'.repeat(6)}<sound segno="A"/><forward><duration>1</duration></forward></measure><measure number="2"><forward><duration>1</duration></forward><sound dalsegno="A"/></measure></part>`;
  const xml = first.xml.replace('</part-list>', '<score-part id="Q"><part-name>Other</part-name></score-part></part-list>').replace('</score-partwise>', `${other}</score-partwise>`);
  for (const source of [xml, xml.replace(/(<part id="P">[\s\S]*?<\/part>)(<part id="Q">[\s\S]*?<\/part>)/u, '$2$1')]) {
    const { midi } = await performance(importScoreDocument(source));
    const pedal = midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1]));
    assert.deepEqual(pedal, [[0, 127], [1, 0], [2, 127], [3, 0]]);
  }
});

for (const kind of ['clip', 'midi'] as const) test(`${kind} sources follow named jumps while bound linked notes retain their original identities`, async () => {
  const { backedScore } = await import('./support/async-measures/performance.js');
  const { projectLinkedClip } = await import('../../src/score/linked-clip-projection.js');
  const document = backedScore(score([note(1), sound('segno="A"') + note(2), note(3) + sound('tocoda="Z"'), note(4) + sound('dalsegno="A"'), note(5), sound('coda="Z"') + note(6)]).xml, kind);
  const before = JSON.stringify(document), result = await performance(document);
  assert.deepEqual(result.path, [1, 2, 3, 4, 1, 2, 3, 5, 6]);
  assert.deepEqual(result.notes.filter(value => value[1] === 4 || value[1] === 6), [[1, 4, 4.02], [5, 6, 6.02]]);
  assert.ok(performanceNotes(result.midi).every(value => value.velocity === 87 && value.releaseVelocity === 43));
  if (kind === 'clip') {
    const group = document.groups[0]!; if (group.kind !== 'clip') throw Error();
    assert.deepEqual(await projectLinkedClip(document, group.id, 'P'), group.sources);
  }
  assert.equal(JSON.stringify(document), before);
});
test('Fine removes unreachable raw controls and EOT while a straight route retains the original tail', async () => {
  const { backedScore } = await import('./support/async-measures/performance.js');
  for (const fine of [false, true]) {
    const document = backedScore(score([note(1), note(2) + (fine ? sound('fine="yes"') : ''), note(3), note(4) + (fine ? sound('dacapo="yes"') : '')]).xml, 'midi');
    const group = document.groups[0]!; if (group.kind !== 'midi') throw Error();
    const track = group.performance.tracks[0]!; track.events.pop();
    track.events.push({ id: 'tail-cc', tick: 600, kind: 'channel', status: 0xb0, data: [1, 71] }, { id: 'tail-end', tick: 700, kind: 'meta', metaType: 0x2f, dataBase64: '' });
    const result = await performance(document);
    assert.equal(result.end, fine ? 6 : 7);
    assert.equal(result.midi.tracks.flatMap(value => value.events).some(value => value.kind === 'channel' && value.data[0] === 1 && value.data[1] === 71), !fine);
  }
});
test('a forward Coda jump reports opaque source state that cannot be restored', async () => {
  const { backedScore } = await import('./support/async-measures/performance.js');
  const document = backedScore(score([note(1) + sound('tocoda="Z" time-only="1"'), note(2), sound('coda="Z"') + note(3)]).xml, 'midi');
  const group = document.groups[0]!; if (group.kind !== 'midi') throw Error();
  group.performance.tracks[0]!.events.push({ id: 'opaque', tick: 150, kind: 'sysex', status: 0xf0, dataBase64: 'fQH3' });
  group.performance.tracks[0]!.events.sort((a, b) => a.tick - b.tick);
  const original = JSON.stringify(document);
  await assert.rejects(exportScoreMidi(document), /opaque MIDI device state/u);
  assert.equal(JSON.stringify(document), original);
});

test('shared targets at an ordinary barline retain controls declared on either adjacent measure', async () => {
  const p = score([note(1), sound('segno="A"') + note(2) + sound('dalsegno="A"')]);
  const q = '<part id="Q"><measure number="1"><attributes><divisions>2</divisions></attributes><forward><duration>2</duration></forward><sound segno="A" damper-pedal="yes"/></measure><measure number="2"><sound damper-pedal="no"><offset>1</offset></sound><note id="q"><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note><sound dalsegno="A"/></measure></part>';
  const xml = p.xml.replace('</part-list>', '<score-part id="Q"><part-name>Other</part-name></score-part></part-list>').replace('</score-partwise>', `${q}</score-partwise>`);
  for (const source of [xml, xml.replace(/(<part id="P">[\s\S]*?<\/part>)(<part id="Q">[\s\S]*?<\/part>)/u, '$2$1')]) {
    const { midi } = await performance(importScoreDocument(source));
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 127], [1.5, 0], [2, 127], [2.5, 0]]);
  }
});
for (const after of ['no', 'yes']) test(`after-jump=${after} retains the selected final ending`, async () => {
  const result = await performance(score([forward + note(1), ending(1) + note(2) + ending(1, 'stop') + back(`after-jump="${after}"`), ending(2) + note(3) + ending(2, 'stop') + sound('fine="yes"'), note(4) + sound('dacapo="yes"')]));
  assert.deepEqual(result.path, after === 'yes' ? [1, 2, 1, 3, 4, 1, 2, 1, 3] : [1, 2, 1, 3, 4, 1, 3]);
});
test('a zero-duration Fine phase retains its own control and excludes later same-beat phases', async () => {
  const document = score([note(1), sound('damper-pedal="yes" fine="yes"'), sound('damper-pedal="no"'), note(2)]);
  const { path, end, midi } = await performance(document); assert.deepEqual(path, [1]); assert.equal(end, 1);
  assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 127]]);
});
test('sound offset overrides the parent direction offset for a fractional return target', async () => {
  const document = score(['<attributes><divisions>3</divisions></attributes><direction><direction-type><segno/></direction-type><offset sound="yes">1</offset><sound segno="A"><offset>2</offset></sound></direction><sound fine="yes"><offset>5</offset></sound><sound dalsegno="A"><offset>8</offset></sound>' + note(1, 12)]);
  assert.deepEqual((await projectXmlPlayback(document, 'P', new Set())).map(value => [value.start.toFraction(), value.end.toFraction()]), [['0', '8/3'], ['8/3', '11/3']]);
});

test('finite zero-duration repetition exceeds the old probe length without becoming a loop', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const { measureTimeline } = await import('../../src/score/measure-timeline.js');
  const { playbackItinerary } = await import('../../src/score/playback-itinerary.js');
  const document = score([forward + back('times="129"')]);
  const itinerary = playbackItinerary(measureTimeline(indexMusicXml(parseMusicXml(document.xml))));
  assert.equal(itinerary.terminal.cursor.toFraction(), '0'); assert.equal(itinerary.visits.length, 129);
});
test('navigation compilation services cancellation before traversing a long document', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const { measureTimeline } = await import('../../src/score/measure-timeline.js');
  const { derivePlaybackItinerary } = await import('../../src/score/playback-itinerary.js');
  const document = score(Array.from({ length: 1800 }, () => '<forward><duration>1</duration></forward>')), original = JSON.stringify(document);
  const controller = new AbortController(), pending = derivePlaybackItinerary(measureTimeline(indexMusicXml(parseMusicXml(document.xml))), controller.signal);
  setImmediate(() => controller.abort()); await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(JSON.stringify(document), original);
});
test('a returned route retains the existing 4096-note encoding capacity', async () => {
  const body = Array.from({ length: 2048 }, (_, index) => note(1).replace('n1', `capacity-${index}`)).join('') + sound('dacapo="yes"');
  const result = await performance(score([body])); assert.equal(result.notes.length, 4096); assert.equal(result.end, 4096);
});

test('missing, reversed and duplicated target diagnostics retain exact target names and document data', async () => {
  const cases = [
    { document: score([note(1) + sound('dalsegno="Lost Verse"')]), match: /Lost Verse/u },
    { document: score([sound('coda="Earlier"') + note(1), note(2) + sound('tocoda="Earlier"')]), match: /Earlier.*wrong direction/u },
    { document: score([sound('segno="Verse A"') + note(1), sound('segno="Verse A"') + note(2)]), match: /Verse A.*different positions/u },
  ];
  for (const { document, match } of cases) {
    const original = JSON.stringify(document); await assert.rejects(exportScoreMidi(document), match); assert.equal(JSON.stringify(document), original);
  }
});
test('simultaneous incompatible transfers report both candidate instructions', async () => {
  const document = score([note(1), sound('segno="A"') + note(2), note(3) + sound('dacapo="yes" dalsegno="A"')]);
  await assert.rejects(exportScoreMidi(document), /Conflicting.*D.C.*D.S./u);
});
test('cross-part conflicts report both authored target names and locations', async () => {
  const original = score([sound('segno="A"') + note(1), sound('segno="B"') + note(2), note(3) + sound('dalsegno="A"')]);
  const part = original.xml.match(/<part id="P">[\s\S]*?<\/part>/u)![0]!.replace('id="P"', 'id="Q"').replace(/id="n/g, 'id="q').replace('dalsegno="A"', 'dalsegno="B"');
  const document = importScoreDocument(original.xml.replace('</part-list>', '<score-part id="Q"><part-name>Other</part-name></score-part></part-list>').replace('</score-partwise>', `${part}</score-partwise>`));
  await assert.rejects(exportScoreMidi(document), /Q.*D.S.*A.*D.S.*B.*P/u);
});

test('tempo conditions owned by different repeat scopes conflict when they actually meet', async () => {
  const document = score([forward + note(1), forward + note(2) + sound('tempo="60" time-only="2"') + back(), sound('tempo="90" time-only="1"') + note(3) + back()]);
  await assert.rejects(exportScoreMidi(document), /conflicting simultaneous tempo or meter/u);
});

test('a single Fine-truncated XML tie retains complete ownership and its linked candidate', async () => {
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { projectLinkedClip } = await import('../../src/score/linked-clip-projection.js');
  const document = scorePerformanceView(score([note(1, 1, '', '<tie type="start"/>') + sound('fine="yes"'), note(1, 1, 'pizzicato="yes"', '<tie type="stop"/>').replace('id="n1"', 'id="tail"')]));
  document.groups.push({ id: 'target', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] }); document.defaults = [{ partId: 'P', groupId: 'target' }];
  const before = JSON.stringify(document), played = await projectXmlPlayback(document, 'P', new Set());
  assert.equal(played.length, 1); assert.deepEqual([...played[0]!.sourceNoteIds].sort(), ['n1', 'tail']); assert.equal(played[0]!.sourceComplete, true);
  assert.deepEqual((await projectLinkedClip(document, 'target', 'P')).map(value => [value.pitch, value.startTime, value.duration]), [[60, 0, 1]]);
  assert.deepEqual((await performance(document)).path, [1]); assert.equal(JSON.stringify(document), before);
});

test('XML token whitespace preserves distinct space and non-breaking-space navigation names', async () => {
  const document = score([sound('segno="A B"') + note(1), sound('segno="A\u00a0B"') + note(2), note(3) + sound('fine="yes"'), note(4) + sound('dalsegno="A\u00a0B"')]);
  assert.deepEqual((await performance(document)).path, [1, 2, 3, 4, 2, 3]);
});

test('opposite same-beat target and jump order across parts reports the two declarations', async () => {
  const p = score([note(1) + sound('tocoda="Z" time-only="1"') + sound('coda="Z"'), note(2)]);
  const part = p.xml.match(/<part id="P">[\s\S]*?<\/part>/u)![0]!.replace('id="P"', 'id="Q"').replace(/id="n/g, 'id="q').replace('<sound tocoda="Z" time-only="1"/><sound coda="Z"/>', '<sound coda="Z"/><sound tocoda="Z" time-only="1"/>');
  const xml = p.xml.replace('</part-list>', '<score-part id="Q"><part-name>Other</part-name></score-part></part-list>').replace('</score-partwise>', `${part}</score-partwise>`);
  for (const source of [xml, xml.replace(/(<part id="P">[\s\S]*?<\/part>)(<part id="Q">[\s\S]*?<\/part>)/u, '$2$1')]) await assert.rejects(exportScoreMidi(importScoreDocument(source)), /navigation order.*Other declaration/u);
});

test('consecutive ending starts retain the existing implied closing repeat boundary', async () => {
  assert.deepEqual((await performance(score([forward + note(1), ending(1) + note(2) + back(), ending(2) + note(3)]))).path, [1, 2, 1, 3]);
});

test('a large admitted explicit navigation condition remains cancellable', async () => {
  const { indexMusicXml } = await import('../../src/score/index.js');
  const { parseMusicXml } = await import('../../src/score/xml.js');
  const { measureTimeline } = await import('../../src/score/measure-timeline.js');
  const { derivePlaybackItinerary } = await import('../../src/score/playback-itinerary.js');
  const passes = Array.from({ length: 130000 }, (_, index) => index + 1).join(',');
  const document = score([note(1) + sound(`dacapo="yes" time-only="${passes}"`)]), before = JSON.stringify(document), controller = new AbortController();
  const pending = derivePlaybackItinerary(measureTimeline(indexMusicXml(parseMusicXml(document.xml))), controller.signal);
  setImmediate(() => controller.abort()); await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(JSON.stringify(document), before);
});

function navigationParts(parts: Record<string, string[]>, order: string[]) {
  return importScoreDocument(`<score-partwise><part-list>${Object.keys(parts).map(id => `<score-part id="${id}"><part-name>${id === 'P' ? 'Piano' : 'Other'}</part-name></score-part>`).join('')}</part-list>${order.map(id => `<part id="${id}">${parts[id]!.map((body, index) => `<measure number="${index + 1}">${index ? '' : '<attributes><divisions>1</divisions></attributes>'}${body}</measure>`).join('')}</part>`).join('')}</score-partwise>`);
}
test('partial cross-part declarations consume the authored To Coda to Coda order', async () => {
  const forward = '<forward><duration>1</duration></forward>', words = '<direction><direction-type><words>label</words></direction-type></direction>'.repeat(6);
  const parts = { P: [forward + sound('coda="Z"'), note(1)], Q: [forward + words + sound('tocoda="Z" time-only="1"') + sound('coda="Z"'), note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) assert.deepEqual((await performance(navigationParts(parts, order))).notes.sort((a, b) => a[0]! - b[0]!), [[1, 1, 2], [5, 1, 2]]);
});
for (const combined of [false, true]) test(`Segno return restores the ${combined ? 'target-owned' : 'preceding same-beat'} pedal state`, async () => {
  const document = score(['<attributes><divisions>2</divisions></attributes><forward><duration>2</duration></forward>' + (combined ? sound('segno="A" damper-pedal="yes"') : sound('damper-pedal="yes"') + sound('segno="A"')) + note(1) + sound('damper-pedal="no"') + note(2) + sound('dalsegno="A"')]);
  const { midi } = await performance(document);
  assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 127], [1.5, 0], [2, 127], [2.5, 0]]);
});
test('Segno return restores a preceding same-beat instrument program', async () => {
  const program = (number: number) => `<sound><midi-instrument id="I"><midi-program>${number}</midi-program></midi-instrument></sound>`;
  const original = score(['<attributes><divisions>2</divisions></attributes><forward><duration>2</duration></forward>' + program(42) + sound('segno="A"') + note(1) + program(80) + note(2) + sound('dalsegno="A"')]);
  const document = importScoreDocument(original.xml.replace('</score-part>', '<midi-instrument id="I"><midi-program>1</midi-program></midi-instrument></score-part>'));
  const { midi } = await performance(document);
  assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xc0 && event.tick > 0).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[0] : -1])), [[1, 41], [1.5, 79], [2, 41], [2.5, 79]]);
});
test('target restoration preserves conflicting tempo sources until they are validated', async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + sound('tocoda="Z" time-only="1"'), sound('tempo="60"') + forward, sound('coda="Z"') + note(1)], Q: [forward, sound('tempo="90"') + forward, forward] };
  const messages: string[] = [];
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const document = navigationParts(parts, order), before = JSON.stringify(document);
    await assert.rejects(exportScoreMidi(document), error => {
      assert.ok(error instanceof Error); assert.match(error.message, /conflicting simultaneous tempo or meter.*Piano \(P\), measure 2, beat offset 0.*Other \(Q\), measure 2, beat offset 0/u); messages.push(error.message); return true;
    }); assert.equal(JSON.stringify(document), before);
  }
  assert.equal(messages[0], messages[1]);
});
for (const other of ['', 'tempo="60"', 'tempo="90" time-only="2"']) test(`target restoration retains one effective tempo with ${other || 'one source'}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + sound('tocoda="Z" time-only="1"'), sound('tempo="60"') + forward, sound('coda="Z"') + note(1)], Q: [forward, (other ? sound(other) : '') + forward, forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { midi } = await performance(navigationParts(parts, order));
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'meta' && event.metaType === 0x51).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'meta' ? Buffer.from(event.dataBase64, 'base64').readUIntBE(0, 3) : -1])), [[0, 500000], [1, 1000000]]);
  }
});

for (const mode of ['later-source', 'target-control'] as const) test(`target restoration keeps the later global tempo from ${mode}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + sound('tocoda="Z" time-only="1"'), sound('tempo="60"') + forward, sound('coda="Z"') + note(1)], Q: [forward, (mode === 'later-source' ? '<sound tempo="90"><offset>0.5</offset></sound>' : '') + forward, (mode === 'target-control' ? sound('tempo="90"') : '') + forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { midi } = await performance(navigationParts(parts, order));
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'meta' && event.metaType === 0x51).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'meta' ? Buffer.from(event.dataBase64, 'base64').readUIntBE(0, 3) : -1])), [[0, 500000], [1, 666667]]);
  }
});

test('an unspecified shared same-beat jump-to-target order locates both declarations', async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + sound('coda="Z"'), note(1)], Q: [forward + sound('tocoda="Z" time-only="1"'), note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) await assert.rejects(exportScoreMidi(navigationParts(parts, order)), /Other \(Q\).*To Coda.*Z.*ambiguous.*Other declaration.*Piano \(P\)/u);
});
test('same-beat target restoration uses the returned condition for its preceding control', async () => {
  const document = score(['<attributes><divisions>2</divisions></attributes><forward><duration>2</duration></forward>' + sound('damper-pedal="yes" time-only="2"') + sound('segno="A"') + note(1) + sound('damper-pedal="no"') + note(2) + sound('dalsegno="A"')]);
  const { midi } = await performance(document);
  assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1.5, 0], [2, 127], [2.5, 0]]);
});
for (const numerator of [3, 5]) test(`target meter restoration validates retained ${numerator}/4 source candidates`, async () => {
  const forward = '<forward><duration>1</duration></forward>', meter = (beats: number) => `<attributes><time><beats>${beats}</beats><beat-type>4</beat-type></time></attributes>`;
  const parts = { P: [forward + sound('tocoda="Z" time-only="1"'), meter(3) + forward, sound('coda="Z"') + note(1)], Q: [forward, meter(numerator) + forward, forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const document = navigationParts(parts, order);
    if (numerator === 5) await assert.rejects(exportScoreMidi(document), /conflicting simultaneous tempo or meter.*Piano \(P\).*Other \(Q\)/u);
    else {
      const { midi } = await performance(document);
      assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'meta' && event.metaType === 0x58).map(event => [event.tick / midi.ticksPerQuarterNote, ...(event.kind === 'meta' ? [...Buffer.from(event.dataBase64, 'base64').subarray(0, 2)] : [])])), [[1, 3, 2]]);
    }
  }
});

test('partial shared navigation order spans equivalent ordinary barline owners', async () => {
  const forward = '<forward><duration>1</duration></forward>', words = '<direction><direction-type><words>label</words></direction-type></direction>'.repeat(6);
  const parts = { P: [forward + sound('coda="Z" damper-pedal="yes"'), note(1)], Q: [forward, words + sound('tocoda="Z" time-only="1"') + sound('coda="Z"') + note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { notes, midi } = await performance(navigationParts(parts, order));
    assert.deepEqual(notes.sort((a, b) => a[0]! - b[0]!), [[1, 1, 2], [5, 1, 2]]);
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 127]]);
  }
});

test('shared targets on opposite sides of a real repeat boundary retain an explicit conflict', async () => {
  const forward = '<forward><duration>1</duration></forward>', start = '<barline location="left"><repeat direction="forward"/></barline>', close = '<barline><repeat direction="backward" after-jump="yes"/></barline>';
  for (const before of [true, false]) {
    const parts = { P: [start + forward + (before ? sound('segno="A"') : '') + close, (before ? '' : sound('segno="A"')) + note(1) + sound('dalsegno="A"')], Q: [forward, note(5)] };
    assert.equal((await performance(navigationParts(parts, ['P', 'Q']))).end, before ? 5 : 4);
  }
  const parts = { P: [start + forward + sound('segno="A"') + close, note(1) + sound('dalsegno="A"')], Q: [forward, sound('segno="A"') + note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const document = navigationParts(parts, order), original = JSON.stringify(document);
    await assert.rejects(exportScoreMidi(document), /Piano \(P\).*repeat or ending boundary.*Other declaration.*Other \(Q\)/u);
    assert.equal(JSON.stringify(document), original);
  }
});

test('complete playback points retain the entry order of nested metronome controls', async () => {
  const metronome = '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>60</per-minute></metronome></direction-type></direction>';
  const { midi, path, end } = await performance(score([note(1) + sound('fine="yes"') + metronome + note(2)]));
  assert.deepEqual(path, [1]); assert.equal(end, 1);
  assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'meta' && event.metaType === 0x51).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'meta' ? Buffer.from(event.dataBase64, 'base64').readUIntBE(0, 3) : -1])), [[0, 500000]]);
});

for (const prefix of [false, true]) test(`incomparable target declarations stay ambiguous with unrelated predecessor=${prefix}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + (prefix ? sound('segno="unrelated"') : '') + sound('coda="Z"'), note(1)], Q: [forward + sound('tocoda="Z" time-only="1"'), note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const document = navigationParts(parts, order), original = JSON.stringify(document);
    await assert.rejects(exportScoreMidi(document), /Other \(Q\).*To Coda.*Z.*ambiguous.*Other declaration.*Piano \(P\)/u);
    assert.equal(JSON.stringify(document), original);
  }
});
for (const prefix of [false, true]) test(`a source-given transitive shared path survives unrelated predecessor=${prefix}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + (prefix ? sound('segno="unrelated"') : '') + sound('segno="bridge"') + sound('coda="Z" damper-pedal="yes"'), note(1)], Q: [forward + sound('tocoda="Z" time-only="1"') + sound('segno="bridge"'), note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { notes, midi, end } = await performance(navigationParts(parts, order));
    assert.deepEqual(notes.sort((a, b) => a[0]! - b[0]!), [[1, 1, 2], [5, 1, 2]]); assert.equal(end, 2);
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 127]]);
  }
});
for (const prefix of [false, true]) test(`incomparable active jumps retain ambiguity with unrelated predecessor=${prefix}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [note(1) + sound('dacapo="yes" time-only="1"'), note(2), sound('coda="Z"') + note(3)], Q: [forward + (prefix ? sound('segno="unrelated"') : '') + sound('tocoda="Z" time-only="1"'), forward, forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) await assert.rejects(exportScoreMidi(navigationParts(parts, order)), /ambiguous|Conflicting playback navigation transfers/u);
});
for (const prefix of [false, true]) test(`an active target-phase Fine needs an actual relation with unrelated predecessor=${prefix}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [note(1) + sound('tocoda="Z" time-only="1"'), forward, sound('fine="yes" time-only="1"') + note(3)], Q: [forward, forward, (prefix ? sound('segno="unrelated"') : '') + sound('coda="Z"') + forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) await assert.rejects(exportScoreMidi(navigationParts(parts, order)), /ambiguous/u);
});

for (const prefix of [false, true]) test(`incomparable D.S. declarations stay ambiguous with unrelated predecessor=${prefix}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + sound('segno="A"'), note(1)], Q: [forward + (prefix ? sound('segno="unrelated"') : '') + sound('dalsegno="A" time-only="1"'), note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) await assert.rejects(exportScoreMidi(navigationParts(parts, order)), /D.S.*A.*ambiguous.*Other declaration/u);
});
test('explicit coincident labels carry their source-proven transitive relation', async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: [forward + sound('segno="bridge" coda="Z" damper-pedal="yes"'), note(1)], Q: [forward + sound('tocoda="Z" time-only="1"') + sound('segno="bridge"'), note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { notes, end } = await performance(navigationParts(parts, order));
    assert.deepEqual(notes.sort((a, b) => a[0]! - b[0]!), [[1, 1, 2], [5, 1, 2]]); assert.equal(end, 2);
  }
});
for (const relation of ['before', 'after', 'inactive'] as const) test(`a target-phase Fine remains usable when its relation is ${relation}`, async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const fine = sound(`fine="yes" time-only="${relation === 'inactive' ? 2 : 1}"`), coda = sound('coda="Z"');
  const parts = { P: [note(1) + sound('tocoda="Z" time-only="1"'), forward, (relation === 'before' ? fine + coda : relation === 'after' ? coda + fine : fine) + note(3)], Q: [forward, forward, coda + forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { path, end } = await performance(navigationParts(parts, order));
    assert.deepEqual(path, relation === 'after' ? [1] : [1, 3]); assert.equal(end, relation === 'after' ? 1 : 2);
  }
});
test('long source-given chains retain transitive reachability and actual MIDI output', async () => {
  const forward = '<forward><duration>1</duration></forward>', chain = Array.from({ length: 1024 }, (_, index) => sound(`segno="chain-${index}"`)).join('');
  const parts = { P: [forward + chain + sound('coda="Z"'), note(1)], Q: [forward + sound('tocoda="Z" time-only="1"') + sound('segno="chain-0"'), note(5)] };
  const { notes, end } = await performance(navigationParts(parts, ['P', 'Q']));
  assert.deepEqual(notes.sort((a, b) => a[0]! - b[0]!), [[1, 1, 2], [5, 1, 2]]); assert.equal(end, 2);
});

test('a real repeat boundary proves shared navigation order without a common part declaration', async () => {
  const forward = '<forward><duration>1</duration></forward>';
  const parts = { P: ['<barline location="left"><repeat direction="forward"/></barline>' + note(1) + sound('tocoda="Z" time-only="1"') + '<barline><repeat direction="backward"/></barline>', note(2)], Q: [forward, sound('coda="Z" damper-pedal="yes"') + note(5)] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { notes, midi, end } = await performance(navigationParts(parts, order));
    assert.deepEqual(notes.sort((a, b) => a[0]! - b[0]!), [[1, 0, 1], [2, 1, 2], [5, 1, 2]]); assert.equal(end, 2);
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 127]]);
  }
});

for (const kind of ['dc', 'ds'] as const) for (const prefix of [false, true]) for (const order of [['P', 'Q'], ['Q', 'P']]) test(`default Fine follows the shared ${kind} closing beat, prefix=${prefix}, parts=${order.join(',')}`, async () => {
  const parts = { P: [(kind === 'ds' ? sound('segno="return"') : '') + note(1) + (prefix ? sound('segno="unrelated"') : '') + sound('fine="yes"')], Q: ['<forward><duration>1</duration></forward>' + sound(kind === 'dc' ? 'dacapo="yes"' : 'dalsegno="return"')] };
  const { notes, end } = await performance(navigationParts(parts, order));
  assert.deepEqual(notes, [[1, 0, 1], [1, 1, 2]]); assert.equal(end, 2);
});
for (const prefix of [false, true]) test(`an explicitly active Fine and return remain ambiguous without a source relation, prefix=${prefix}`, async () => {
  const parts = { P: [note(1) + (prefix ? sound('segno="unrelated"') : '') + sound('fine="yes" time-only="1"')], Q: ['<forward><duration>1</duration></forward>' + sound('dacapo="yes"')] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) await assert.rejects(exportScoreMidi(navigationParts(parts, order)), /ambiguous/u);
});
for (const prefix of [false, true]) test(`conditional controls share the return closing context after a local repeat, prefix=${prefix}`, async () => {
  const forward = '<forward><duration>1</duration></forward>', free = '<attributes><time><senza-misura/></time></attributes>';
  const parts = { P: [note(1), free + '<barline location="left"><repeat direction="forward"/></barline><barline><repeat direction="backward" times="3"/></barline>', (prefix ? sound('segno="unrelated-a"') + sound('segno="unrelated-b"') : '') + sound('damper-pedal="yes" time-only="2"'), note(2)], Q: [forward, free, sound('dacapo="yes"'), forward] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { midi, end } = await performance(navigationParts(parts, order));
    assert.equal(end, 3);
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), [[1, 0], [2, 127]]);
  }
});
for (const prefix of [false, true]) test(`default Fine at an incomparable return entry retains its entry ambiguity, prefix=${prefix}`, async () => {
  const parts = { P: [sound('fine="yes"') + note(1)], Q: [(prefix ? sound('segno="unrelated"') : '') + sound('segno="A"') + '<forward><duration>1</duration></forward>' + sound('dalsegno="A"')] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const document = navigationParts(parts, order), original = JSON.stringify(document);
    await assert.rejects(exportScoreMidi(document), /Segno.*A.*Fine.*ambiguous.*Other declaration/u);
    assert.equal(JSON.stringify(document), original);
  }
});
for (const relation of ['before', 'after', 'coincident'] as const) test(`default Fine respects an authored ${relation} relation at the return entry`, async () => {
  const entry = relation === 'coincident' ? sound('segno="A" fine="yes"') : relation === 'before' ? sound('fine="yes"') + sound('segno="A"') : sound('segno="A"') + sound('fine="yes"');
  const { notes, end } = await performance(score([entry + note(1) + sound('dalsegno="A"')]));
  assert.deepEqual(notes, relation === 'before' ? [] : [[1, 0, 1]]); assert.equal(end, relation === 'before' ? 0 : 1);
});
for (const before of [false, true]) test(`transitive source relations place a default Fine ${before ? 'before' : 'inside'} the return entry`, async () => {
  const fine = sound('fine="yes"'), bridge = sound('coda="bridge"'), target = sound('segno="A"');
  const parts = { P: [(before ? fine + bridge : bridge + fine) + note(1)], Q: [(before ? bridge + target : target + bridge) + '<forward><duration>1</duration></forward>' + sound('dalsegno="A"')] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { notes, end } = await performance(navigationParts(parts, order));
    assert.deepEqual(notes, before ? [] : [[1, 0, 1]]); assert.equal(end, before ? 0 : 1);
  }
});
for (const before of [false, true]) test(`transitive control order ${before ? 'before' : 'after'} a return keeps its actual conditional owner`, async () => {
  const step = '<forward><duration>1</duration></forward>', free = '<attributes><time><senza-misura/></time></attributes>', bridge = sound('segno="bridge"'), control = sound('damper-pedal="yes" time-only="2"'), dc = sound('dacapo="yes"');
  const parts = { P: [note(1), free + forward + back('times="3"'), before ? control + bridge : bridge + control, note(2)], Q: [step, free, before ? bridge + dc : dc + bridge, step] };
  for (const order of [['P', 'Q'], ['Q', 'P']]) {
    const { midi, end } = await performance(navigationParts(parts, order));
    assert.equal(end, 3);
    assert.deepEqual(midi.tracks.flatMap(track => track.events.filter(event => event.kind === 'channel' && (event.status & 0xf0) === 0xb0 && event.data[0] === 64).map(event => [event.tick / midi.ticksPerQuarterNote, event.kind === 'channel' ? event.data[1] : -1])), before ? [[1, 0], [2, 127]] : [[1, 0]]);
  }
});
test('coincident return and default Fine retain distinct active passes', async () => {
  const { notes, end } = await performance(score([note(1) + sound('dacapo="yes" fine="yes"')]));
  assert.deepEqual(notes, [[1, 0, 1], [1, 1, 2]]); assert.equal(end, 2);
});
test('a default Fine with incompatible return owners reports their actual sources', async () => {
  const step = '<forward><duration>2</duration></forward>';
  const parts = { P: [note(1) + sound('fine="yes"') + note(2)], Q: [sound('segno="A"') + step + sound('dacapo="yes"')], R: [step + sound('dalsegno="A"')] };
  for (const order of [['P', 'Q', 'R'], ['R', 'Q', 'P']]) await assert.rejects(exportScoreMidi(navigationParts(parts, order)), /incompatible conditional owners.*Other declaration/u);
});
test('source-ordered return endpoints select the innermost compatible region', async () => {
  const { path, end } = await performance(score([note(1), sound('segno="A"') + note(2) + sound('fine="yes"'), note(3) + sound('dalsegno="A"') + sound('dacapo="yes"')]));
  assert.deepEqual(path, [1, 2, 3, 2]); assert.equal(end, 4);
});
test('return boundary compilation retains long source-given chains', async () => {
  const chain = Array.from({ length: 1024 }, (_, index) => sound(`segno="chain-${index}"`)).join('');
  const parts = { P: [note(1) + chain + sound('dacapo="yes"')], Q: ['<forward><duration>1</duration></forward>' + sound('fine="yes"')] };
  const { notes, end } = await performance(navigationParts(parts, ['P', 'Q']));
  assert.deepEqual(notes, [[1, 0, 1], [1, 1, 2]]); assert.equal(end, 2);
});
test('synchronous grace insertion preserves donors across a shared default Fine boundary', async () => {
  const { createScoreEditor } = await import('../../src/score/editor.js');
  const meter = '<attributes><time><beats>1</beats><beat-type>4</beat-type></time></attributes>', grace = '<note id="g"><grace steal-time-previous="25"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>';
  const parts = { P: [meter + note(1), grace + sound('segno="unrelated"') + sound('fine="yes"')], Q: [meter + '<forward><duration>1</duration></forward>', sound('dacapo="yes"')] };
  const document = navigationParts(parts, ['P', 'Q']), editor = await createScoreEditor(document);
  const result = (await editor.apply([{ type: 'insert-measures', partId: 'P', staff: 1, beforeMeasureIndex: 1, count: 1 }], 0)).document;
  const { notes, end } = await performance(result);
  assert.deepEqual(notes, [[1, 0, 0.75], [3, 0.75, 1], [1, 2, 2.75], [3, 2.75, 3]]); assert.equal(end, 4);
  assert.equal((await editor.undo(1)).xml, document.xml); assert.equal((await editor.redo(2)).xml, result.xml);
});
