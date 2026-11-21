import { XMLBuilder } from 'fast-xml-parser';
import type { StaffScorePage } from './score.js';
import { StaffScoreError } from './rhythm.js';
import { validateGuitarProjection } from './guitar.js';
import { GUITAR_OPEN_PITCHES } from '../guitar.js';
export type ScoreView = 'staff' | 'guitar-tab';
export interface ScoreMusicXmlOptions { view?: ScoreView; guitarPositions?: ReadonlyMap<number, { string: number; fret: number }>; title?: string }
export interface ScoreProjectionBinding { noteId: string; sourceIds: string[] }
interface EditableScoreOptions extends ScoreMusicXmlOptions { tempo?: number; partId: string; partName: string; sourceIds: readonly string[] }

type XmlNode = Record<string, unknown>;
const node = (name: string, children: XmlNode[] = [], attributes?: Record<string, string | number>): XmlNode => ({
  [name]: children, ...(attributes ? { ':@': Object.fromEntries(Object.entries(attributes).map(([key, value]) => [`@_${key}`, value])) } : {}),
});
const text = (name: string, value: string | number) => node(name, [{ '#text': value }]);
const DIVISIONS = 96;
const durationTypes = { w: 'whole', h: 'half', q: 'quarter', '8': 'eighth', '16': '16th', '32': '32nd', '64': '64th' };

/** MusicXML adapter shared by read-only previews and source-bound editable scores. */
export function scoreMusicXml(page: StaffScorePage, options: ScoreMusicXmlOptions = {}): string {
  return encodeScore(page, options).xml;
}

export function editableScoreMusicXml(page: StaffScorePage, options: EditableScoreOptions): { xml: string; bindings: ScoreProjectionBinding[] } {
  return encodeScore(page, options, options);
}

function encodeScore(page: StaffScorePage, options: ScoreMusicXmlOptions, source?: EditableScoreOptions): { xml: string; bindings: ScoreProjectionBinding[] } {
  const tab = options.view === 'guitar-tab';
  const bindings: ScoreProjectionBinding[] = [];
  let serial = 0;
  const identity = (indices: readonly number[]): Record<string, string> => {
    if (!source) return {};
    const noteId = `${source.partId}-note-${++serial}`;
    bindings.push({ noteId, sourceIds: indices.map(index => source.sourceIds[index]!) });
    return { id: noteId };
  };
  if (tab) validateGuitarProjection(page, options.guitarPositions);
  const clefs: Array<'treble' | 'bass'> = page.usesTreble && page.usesBass ? ['treble', 'bass'] : [page.usesBass ? 'bass' : 'treble'];
  const measures = page.measures.map((measure, measureIndex) => {
    const content: XmlNode[] = [];
    const previous = page.measures[measureIndex - 1];
    const meterChanged = !previous || previous.numerator !== measure.numerator || previous.denominator !== measure.denominator;
    const attributes: XmlNode[] = [];
    if (measureIndex === 0) attributes.push(text('divisions', DIVISIONS), node('key', [text('fifths', 0)]));
    if (meterChanged) attributes.push(node('time', [text('beats', measure.numerator), text('beat-type', measure.denominator)]));
    if (measureIndex === 0) {
      attributes.push(text('staves', tab ? 1 : clefs.length));
      if (tab) {
        attributes.push(node('clef', [text('sign', 'TAB'), text('line', 5)], { number: 1 }));
        attributes.push(node('staff-details', [text('staff-lines', 6), ...[...GUITAR_OPEN_PITCHES].reverse().map((pitch, index) => node('staff-tuning', [text('tuning-step', ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'][pitch % 12]!), text('tuning-octave', Math.floor(pitch / 12) - 1)], { line: index + 1 }))]));
      } else clefs.forEach((clef, index) => attributes.push(node('clef', [text('sign', clef === 'treble' ? 'G' : 'F'), text('line', clef === 'treble' ? 2 : 4)], { number: index + 1 })));
    }
    if (attributes.length) content.push(node('attributes', attributes));
    if (measureIndex === 0 && source?.tempo !== undefined) content.push(node('sound',[],{tempo:source.tempo}));
    const barDuration = Math.round((measure.endBeat - measure.startBeat) * DIVISIONS);
    for (const [voiceIndex, voice] of measure.voices.entries()) {
      if (voiceIndex) content.push(node('backup', [text('duration', barDuration)]));
      const staff = tab ? 1 : clefs.indexOf(voice.clef) + 1;
      const empty = voice.events.every(event => event.pitches.length === 0);
      if (empty) {
        const activePeer = measure.voices.some(peer => (tab || peer.clef === voice.clef) && peer.events.some(event => event.pitches.length));
        const firstVoice = measure.voices.find(peer => (tab || peer.clef === voice.clef));
        content.push(node('note', [node('rest', [], { measure: 'yes' }), text('duration', barDuration), text('voice', voice.id), text('staff', staff)],
          { ...identity([]), ...(activePeer || firstVoice !== voice ? { 'print-object': 'no' } : {}) }));
        continue;
      }
      for (const [eventIndex, event] of voice.events.entries()) {
        const previousEvent = voice.events[eventIndex - 1], nextEvent = voice.events[eventIndex + 1];
        const tupletStart = event.tuplet && previousEvent?.tuplet?.groupId !== event.tuplet.groupId;
        const tupletEnd = event.tuplet && nextEvent?.tuplet?.groupId !== event.tuplet.groupId;
        const pitches = tab || source ? event.pitches.flatMap(pitch => pitch.sourceIndices.map(index => ({ ...pitch, sourceIndices: [index] }))) : event.pitches;
        for (const [pitchIndex, pitch] of (pitches.length ? pitches : [undefined]).entries()) {
          const values: XmlNode[] = [], notations: XmlNode[] = [];
          if (pitchIndex) values.push(node('chord'));
          if (pitch) {
            // MusicXML pitch octaves begin at 0 (MIDI 12); keep the source pitch exact.
            if (pitch.pitch < 12) throw new StaffScoreError('This part contains notes below the staff notation range. View them in Piano Roll.');
            const step = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'][pitch.pitch % 12]!;
            const sharp = [1, 3, 6, 8, 10].includes(pitch.pitch % 12);
            values.push(node('pitch', [text('step', step), ...(sharp ? [text('alter', 1)] : []), text('octave', Math.floor(pitch.pitch / 12) - 1)]));
          } else values.push(node('rest'));
          if (pitch && tab) {
            const position = options.guitarPositions!.get(pitch.sourceIndices[0]!)!;
            notations.push(node('technical', [text('string', position.string), text('fret', position.fret)]));
          }
          values.push(text('duration', Math.round(event.durationBeats * DIVISIONS)));
          // A score fragment contains complete tie pairs. Page-edge continuations
          // are drawn by the engraving adapter using the source event flags.
          const firstEvent = measureIndex === 0 && eventIndex === 0;
          const lastEvent = measureIndex === page.measures.length - 1 && eventIndex === voice.events.length - 1;
          if (pitch) for (const [active, type] of [[pitch.tieFromPrevious && !firstEvent, 'stop'], [pitch.tieToNext && !lastEvent, 'start']] as const) if (active) {
            values.push(node('tie', [], { type })); notations.push(node('tied', [], { type }));
          }
          values.push(text('voice', voice.id), text('type', durationTypes[event.duration]));
          for (let dot = 0; dot < event.dots; dot++) values.push(node('dot'));
          if (event.tuplet) values.push(node('time-modification', [text('actual-notes', event.tuplet.numNotes), text('normal-notes', event.tuplet.notesOccupied), text('normal-type', 'eighth')]));
          if (tab && pitch) values.push(text('stem', 'down'));
          values.push(text('staff', staff));
          if (pitchIndex === 0) {
            if (tupletStart) notations.push(node('tuplet', [], { type: 'start', number: 1 }));
            if (tupletEnd) notations.push(node('tuplet', [], { type: 'stop', number: 1 }));
          }
          if (notations.length) values.push(node('notations', notations));
          content.push(node('note', values, identity(pitch?.sourceIndices ?? [])));
        }
      }
    }
    return node('measure', content, { number: measure.number, ...(measure.endBeat - measure.startBeat < measure.numerator * 4 / measure.denominator - 1e-7 ? { implicit: 'yes' } : {}) });
  });
  const partId = source?.partId ?? 'P1';
  const document = node('score-partwise', [...(options.title ? [node('work', [text('work-title', options.title)])] : []), node('part-list', [node('score-part', [text('part-name', source?.partName ?? 'MIDI')], { id: partId })]), node('part', measures, { id: partId })], { version: '4.0' });
  return { xml: '<?xml version="1.0" encoding="UTF-8"?>' + new XMLBuilder({ preserveOrder: true, ignoreAttributes: false, suppressEmptyNode: true }).build([document]), bindings };
}
