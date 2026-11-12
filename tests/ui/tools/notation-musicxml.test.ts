import assert from 'node:assert/strict';
import test from 'node:test';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { createStaffScorePage } from '../../../src/ui/client/notation/score.js';
import { scoreMusicXml } from '../../../src/ui/client/notation/musicxml.js';
import { StaffScoreError } from '../../../src/ui/client/notation/rhythm.js';
import type { MidiPianoRollData } from '../../../src/ui/client/midi-piano-roll.js';

type Element = Record<string, any>;
const children = (elements: Element[], name: string): Element[][] => elements.filter(element => name in element).map(element => element[name]);
const value = (elements: Element[], name: string): any => children(elements, name)[0]?.[0]?.['#text'];
const attributes = (elements: Element[], name: string) => elements.filter(element => name in element).map(element => element[':@'] ?? {});
function read(data: MidiPianoRollData, grid: 'auto' | 'triplet' = 'auto', startBeat = 0) {
  const page = createStaffScorePage(data, { grid, barCount: 8, startBeat });
  const xml = scoreMusicXml(page);
  assert.equal(XMLValidator.validate(xml), true);
  const document = new XMLParser({ preserveOrder: true, ignoreAttributes: false }).parse(xml) as Element[];
  const measures = children(children(children(document, 'score-partwise')[0]!, 'part')[0]!, 'measure');
  let divisions = 0;
  const notes = measures.flatMap((measure, measureIndex) => {
    const changedDivisions = value(children(measure, 'attributes')[0] ?? [], 'divisions');
    if (changedDivisions !== undefined) divisions = Number(changedDivisions);
    let position = 0, previousStart = 0;
    const result: { pitch?: number; voice: number; start: number; duration: number; dots: number; type: string; tie: string[]; tied: string[]; tuplets: string[]; staff: number; timeModification: any; fullRest: boolean; hidden: boolean }[] = [];
    for (const element of measure) {
      if (element.backup) { position -= Number(value(element.backup, 'duration')); assert.ok(position >= 0); }
      if (!element.note) continue;
      const note = element.note as Element[], duration = Number(value(note, 'duration'));
      const chord = children(note, 'chord').length > 0;
      const start = chord ? previousStart : position;
      if (!chord) { previousStart = start; position += duration; }
      const pitch = children(note, 'pitch')[0];
      const semitones: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
      result.push({ ...(pitch ? { pitch: (Number(value(pitch, 'octave')) + 1) * 12 + semitones[value(pitch, 'step')]! + Number(value(pitch, 'alter') ?? 0) } : {}),
        voice: Number(value(note, 'voice')), staff: Number(value(note, 'staff')),
        start: page.measures[measureIndex]!.startBeat + start / divisions, duration: duration / divisions,
        type: value(note, 'type'), dots: children(note, 'dot').length,
        tie: attributes(note, 'tie').map(a => a['@_type']), tied: attributes(children(note, 'notations')[0] ?? [], 'tied').map(a => a['@_type']),
        tuplets: attributes(children(note, 'notations')[0] ?? [], 'tuplet').map(a => a['@_type']),
        timeModification: children(note, 'time-modification')[0], fullRest: attributes(note, 'rest')[0]?.['@_measure'] === 'yes',
        hidden: element[':@']?.['@_print-object'] === 'no',
      });
    }
    const length = page.measures[measureIndex]!.endBeat - page.measures[measureIndex]!.startBeat;
    assert.equal(position / divisions, length);
    return result;
  });
  return { page, xml, notes };
}
const n = (pitch: number, startTime: number, duration: number) => ({ pitch, startTime, duration });

test('MusicXML preserves its lowest supported pitch and reports lower MIDI notes without transposing them', () => {
  const low = Object.freeze(n(11, 0, 1));
  assert.throws(() => read({ durationBeats: 1, notes: [low] }), StaffScoreError);
  assert.equal(low.pitch, 11);
  const { notes } = read({ durationBeats: 1, notes: [n(12, 0, 1)] });
  assert.equal(notes[0]!.pitch, 12);
});

test('MusicXML keeps 3.5 beats as a tied half and dotted quarter, with separate sound and notation ties', () => {
  const { notes } = read({ durationBeats: 4, notes: [n(60, 0, 3.5)] });
  assert.deepEqual(notes.filter(note => note.pitch !== undefined).map(note => [note.pitch, note.start, note.duration, note.type, note.dots, note.tie, note.tied]),
    [[60, 0, 2, 'half', 0, ['start'], ['start']], [60, 2, 1.5, 'quarter', 1, ['stop'], ['stop']]]);
  assert.deepEqual(notes.filter(note => note.pitch === undefined).map(note => [note.start, note.duration]), [[3.5, .5]]);
});

test('page fragments contain complete tie pairs while their source events retain both edge continuations', () => {
  const data = { durationBeats: 48, notes: [n(60, 0, 40)] };
  const first = read(data);
  const second = read(data, 'auto', 32);
  const sounding = second.notes.filter(note => note.pitch !== undefined);
  assert.deepEqual(first.notes.at(-1)!.tie, ['stop']);
  assert.equal(first.page.measures.at(-1)!.voices[0]!.events.at(-1)!.pitches[0]!.tieToNext, true);
  assert.equal(second.page.measures[0]!.voices[0]!.events[0]!.pitches[0]!.tieFromPrevious, true);
  assert.deepEqual(sounding.map(note => [note.start, note.duration, note.tie, note.tied]),
    [[32, 4, ['start'], ['start']], [36, 4, ['stop'], ['stop']]]);
});

test('MusicXML chords do not advance time and independent voices use backups without cutting sustained notes', () => {
  const { notes } = read({ durationBeats: 4, notes: [n(60, 0, 4), n(67, 0, .5), n(71, 0, .5), n(69, .5, .5), n(48, 1, 2)] });
  const held = notes.filter(note => note.pitch === 60);
  assert.equal(held.length, 1); assert.equal(held[0]!.duration, 4); assert.deepEqual(held[0]!.tie, []);
  const melody = notes.filter(note => note.pitch === 67 || note.pitch === 71 || note.pitch === 69);
  assert.deepEqual(melody.map(note => [note.pitch, note.start, note.duration]), [[67, 0, .5], [71, 0, .5], [69, .5, .5]]);
  assert.equal(new Set(melody.map(note => note.voice)).size, 1);
  assert.notEqual(melody[0]!.voice, held[0]!.voice);
  assert.equal(notes.find(note => note.pitch === 48)!.staff, 2);
});

test('MusicXML tuples carry an exact 3:2 time modification and a complete tuplet bracket', () => {
  const { notes } = read({ durationBeats: 1, notes: [n(60, 0, 1 / 3), n(62, 1 / 3, 1 / 3), n(64, 2 / 3, 1 / 3)] });
  const sounding = notes.filter(note => note.pitch !== undefined);
  assert.equal(sounding.reduce((sum, note) => sum + note.duration, 0), 1);
  assert.deepEqual(sounding.map(note => note.tuplets), [['start'], [], ['stop']]);
  for (const note of sounding) {
    assert.equal(value(note.timeModification, 'actual-notes'), 3); assert.equal(value(note.timeModification, 'normal-notes'), 2);
    assert.equal(note.type, 'eighth');
  }
});

test('empty 3/4 measures encode one complete-measure rest instead of three beat rests', () => {
  const { notes } = read({ durationBeats: 6, notes: [], notationTiming: { ticksPerQuarterNote: 480,
    timeSignatures: [{ tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 }] } });
  assert.deepEqual(notes.map(note => [note.start, note.duration, note.fullRest, note.hidden]), [[0, 3, true, false], [3, 3, true, false]]);
});

test('TAB MusicXML preserves physical string/fret pitch, six sustained voices and title escaping', async () => {
  const { prepareGuitarNotation } = await import('../../../src/ui/client/notation/guitar.js');
  const data = { durationBeats: 8, notes: [n(40,0,4), n(50,0,3), n(55,0,2), n(59,0,1.5), n(64,0,1), n(69,0,.5)] };
  const positions = prepareGuitarNotation(data);
  const page = createStaffScorePage(data, { grid:'auto', barCount:8 });
  const xml = scoreMusicXml(page, { view:'guitar-tab', guitarPositions:positions, title:'A & B <guitar>' });
  assert.equal(XMLValidator.validate(xml), true);
  const parsed = new XMLParser({ ignoreAttributes:false }).parse(xml)['score-partwise'];
  assert.equal(parsed.work['work-title'], 'A & B <guitar>');
  const measures = parsed.part.measure;
  assert.equal(measures[0].attributes.clef.sign, 'TAB');
  assert.equal(measures[0].attributes['staff-details']['staff-lines'], 6);
  assert.deepEqual(measures[0].attributes['staff-details']['staff-tuning'].map((t: any) => [t['tuning-step'],t['tuning-octave']]), [['E',2],['A',2],['D',3],['G',3],['B',3],['E',4]]);
  const sounding = measures.flatMap((measure: any) => measure.note).filter((note: any) => note.pitch);
  assert.equal(new Set(sounding.map((note: any) => note.voice)).size, 6);
  for (const note of sounding) {
    assert.equal(note.staff, 1);
    const technical = note.notations.technical;
    const open = [64,59,55,50,45,40][technical.string - 1]!;
    const step = {C:0,D:2,E:4,F:5,G:7,A:9,B:11}[note.pitch.step as 'C'];
    assert.equal(open + technical.fret, (note.pitch.octave+1)*12+step+(note.pitch.alter??0));
  }
});

test('guitar preparation reports every unmapped source note and leaves original MIDI intact', async () => {
  const { prepareGuitarNotation, GuitarNotationError } = await import('../../../src/ui/client/notation/guitar.js');
  const data = Object.freeze({ durationBeats:1, notes:Object.freeze([Object.freeze(n(39,0,1)),Object.freeze(n(89,0,1))]) });
  assert.throws(() => prepareGuitarNotation(data as unknown as MidiPianoRollData), error => error instanceof GuitarNotationError && error.count===2 && error.range===2);
  assert.deepEqual(data.notes.map(note=>note.pitch),[39,89]);
});

test('TAB preserves equal-pitch source notes on separate physical strings', async () => {
  const { prepareGuitarNotation } = await import('../../../src/ui/client/notation/guitar.js');
  const data = { durationBeats:1, notes:[n(64,0,1),n(64,0,1)] };
  const xml = scoreMusicXml(createStaffScorePage(data,{grid:'auto',barCount:8}),{view:'guitar-tab',guitarPositions:prepareGuitarNotation(data)});
  const parsed = new XMLParser({ignoreAttributes:false}).parse(xml)['score-partwise'].part.measure;
  const notes = (Array.isArray(parsed) ? parsed : [parsed]).flatMap((measure:any)=>measure.note).filter((note:any)=>note.pitch);
  assert.equal(notes.length,2);
  assert.equal(new Set(notes.map((note:any)=>note.notations.technical.string)).size,2);
  assert.ok('chord' in notes[1]);
});

test('TAB rejects source fingering collisions introduced by notation quantization', async () => {
  const { prepareGuitarNotation } = await import('../../../src/ui/client/notation/guitar.js');
  const data = Object.freeze({durationBeats:1,notes:Object.freeze([Object.freeze(n(64,0,.01)),Object.freeze(n(65,.02,.01))])});
  const original = JSON.stringify(data);
  const positions = prepareGuitarNotation(data as unknown as MidiPianoRollData);
  assert.deepEqual([...positions.values()],[{string:1,fret:0},{string:1,fret:1}]);
  const page = createStaffScorePage(data as unknown as MidiPianoRollData,{grid:'auto',barCount:8,view:'guitar-tab'});
  assert.throws(()=>scoreMusicXml(page,{view:'guitar-tab',guitarPositions:positions}),StaffScoreError);
  assert.equal(JSON.stringify(data),original);
});

test('TAB accepts adjacent same-string notes and tied source fragments without changing fingering', async () => {
  const { prepareGuitarNotation } = await import('../../../src/ui/client/notation/guitar.js');
  for (const data of [
    {durationBeats:2,notes:[n(64,0,1),n(65,1,1)]},
    {durationBeats:48,notes:[n(64,0,40)]},
  ]) {
    const original = JSON.stringify(data);
    const positions = prepareGuitarNotation(data);
    const fingering = JSON.stringify([...positions]);
    for (const startBeat of data.durationBeats>32 ? [0,32] : [0]) {
      const page = createStaffScorePage(data,{grid:'auto',barCount:8,view:'guitar-tab',startBeat});
      assert.equal(XMLValidator.validate(scoreMusicXml(page,{view:'guitar-tab',guitarPositions:positions})),true);
    }
    assert.equal(JSON.stringify(data),original);
    assert.equal(JSON.stringify([...positions]),fingering);
  }
});
