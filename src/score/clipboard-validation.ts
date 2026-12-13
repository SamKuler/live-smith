import { assertFigureDurations, readFiguredBass } from './figured-bass.js';
import { DOMParser, XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import { Validator, type Schema } from '@cfworker/json-schema';
import Fraction from 'fraction.js';
import { readPassageDirections } from './passage-directions.js';
import { decodeScoreClipboard } from './clipboard-codec.js';
import type { ScoreClipboardFragment } from './clipboard-fragment.js';
import { decimalText, durationBeats, rational } from './rhythm-time.js';
import { clipboardSourceDocument } from './clipboard-source.js';
import { memberTuplets, timeModificationRatio } from './rhythm-tuplets.js';
import { indexMusicXml, pitchToMidi } from './index.js';
import { parseMusicXml, child, childElements, childText } from './xml.js';
import { assertCompleteSourceTies, tiePitchIdentity } from './ties.js';
import { drumAppearanceProperties } from './instrument-definition.js';
import { NOTE_VALUES, type NoteValue, ScoreError } from './types.js';

const string = { type: 'string', minLength: 1, maxLength: 128 } as const;
const xml = { type: 'string', minLength: 1, maxLength: 32 * 1024 * 1024 } as const;
const fraction = { type: 'string', minLength: 1, maxLength: 128, pattern: '^-?(?:0|[1-9][0-9]*)(?:/[1-9][0-9]*)?$' } as const;
const number = { type: 'number' } as const;
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({ type: 'object', additionalProperties: false, properties, required });
const list = (items: Schema, minItems = 0): Schema => ({ type: 'array', minItems, maxItems: 4096, items });
const context = object({ transpose: number, transposeDiatonic: number, clef: string, tuning: list({ anyOf: [{ type: 'number' }, { type: 'null' }] }) }, ['transpose']);
const segment = object({ id: string, lane: string, at: fraction, duration: fraction, divisions: fraction, xml, context,
  figuredBass: list(object({ xml, divisions: fraction }), 1) }, ['id', 'lane', 'at', 'duration', 'divisions', 'xml', 'context']);
const tuplet = object({ start: fraction, end: fraction, complete: { type: 'boolean' }, template: xml, staff:{type:'integer',minimum:1,maximum:128} },['start','end','complete','template']);
const event = object({ id: string, kind: { enum: ['pitched', 'unpitched', 'rest'] }, chord: string, structural: { type: 'boolean' }, segments: list(segment, 1), tuplet, source: object({ group: string, note: string }) }, ['id', 'kind', 'chord', 'structural', 'segments']);
const midiNote = object({ id: string, velocity: { type: 'integer', minimum: 1, maximum: 127 }, releaseVelocity: { type: 'integer', minimum: 0, maximum: 127 }, off: { enum: ['note-off', 'note-on-zero'] }, startResidualTicks: fraction, endResidualTicks: fraction, route: string });
const clipNote = object({ id: string, velocity: number, releaseVelocity: number, muted: { type: 'boolean' }, probability: number, velocityDeviation: number, startResidualBeats: fraction, endResidualBeats: fraction }, ['id', 'startResidualBeats', 'endResidualBeats']);
const group = { anyOf: [object({ id: string, kind: { const: 'midi' }, ppq: { type: 'integer', minimum: 1, maximum: 32767 }, notes: list(midiNote, 1), routes: list(object({ id: string, channel: { type: 'integer', minimum: 1, maximum: 16 } }), 1) }), object({ id: string, kind: { const: 'clip' }, notes: list(clipNote, 1) })] };
const direction = object({ lane: string, at: fraction, xml,
  sound: object({ at: fraction, tempo: string, dynamics: string, passes: list({ type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, 1) }, ['at'])
}, ['lane', 'at', 'xml']);
const schema = object({ directions: list(direction, 1), version: { const: 1 }, anchor: string, parts: list(object({ id: string, name: { type: 'string', maxLength: 4096 }, instruments: list(xml), players: list(xml), appearances:list(object({id:string,...drumAppearanceProperties})) }, ['id','name','instruments','players']), 1), lanes: list(object({ id: string, part: string, voice: string, staff: { type: 'integer', minimum: 1, maximum: 128 } }), 1), events: list(event, 1), groups: list(group), fixedRelations: list(object({ endpoints: list(string, 2), fixed: list(object({ at: fraction, xml }), 1) })) }, ['version', 'anchor', 'parts', 'lanes', 'events', 'groups', 'fixedRelations']);
const validator = new Validator(schema);
const invalid = (): never => { throw new ScoreError('invalid-edit', 'The score clipboard fragment is invalid.'); };
const unique = (ids: string[]) => { if (new Set(ids).size !== ids.length) invalid(); };
function element(source: string, name: string): Element {
  try {
    const doc = new DOMParser({ onError: (_level, message) => { throw new Error(message); } }).parseFromString(source, 'application/xml');
    if (doc.doctype || !doc.documentElement || doc.documentElement.namespaceURI || doc.documentElement.localName !== name || Array.from(doc.childNodes).some(node => node !== doc.documentElement && node.nodeType !== 3)) return invalid();
    return doc.documentElement;
  } catch { return invalid(); }
}

/** Decode and validate all structural references before a fragment enters an editor. */
export function parseScoreClipboard(text: string): ScoreClipboardFragment {
  return readScoreClipboard(text).fragment;
}

export function readScoreClipboard(text: string, destination?: Document) {
  const value = decodeScoreClipboard(text).value;
  if (!validator.validate(value).valid) return invalid();
  const fragment = value as ScoreClipboardFragment;
  unique(fragment.parts.map(part => part.id)); unique(fragment.lanes.map(lane => lane.id));
  unique(fragment.events.map(event => event.id)); unique(fragment.groups.map(group => group.id));
  const parts = new Set(fragment.parts.map(part => part.id)), lanes = new Map(fragment.lanes.map(lane => [lane.id, lane]));
  if (fragment.lanes.some(lane => !parts.has(lane.part))) invalid();
  const declarations = new Map<string, { instruments: Set<string>; players: Set<string> }>();
  for (const part of fragment.parts) {
    const instruments = new Set<string>(), players = new Set<string>(), types = new Set<string>();
    for (const value of part.instruments) {
      const parsed = element(value, value.includes('<midi-instrument') ? 'midi-instrument' : 'score-instrument');
      const id = parsed.getAttribute('id'); if (!id || types.has(`${parsed.localName}:${id}`)) invalid();
      types.add(`${parsed.localName}:${id}`); instruments.add(id!);
    }
    if (part.appearances) {
      unique(part.appearances.map(item => item.id));
      if (part.appearances.some(item => !types.has('score-instrument:' + item.id) || !types.has('midi-instrument:' + item.id))) invalid();
    }
    for (const value of part.players) { const id = element(value, 'player').getAttribute('id'); if (!id || players.has(id)) invalid(); players.add(id!); }
    declarations.set(part.id, { instruments, players });
  }
  const sources = new Map<string, Set<string>>();
  for (const group of fragment.groups) {
    unique(group.notes.map(note => note.id));
    sources.set(group.id, new Set(group.notes.map(note => note.id)));
    if (group.kind === 'midi') {
      unique(group.routes.map(route => route.id));
      const routes = new Set(group.routes.map(route => route.id));
      if (group.notes.some(note => !routes.has(note.route))) invalid();
    }
  }
  type FragmentTuplet = { start:Fraction; end:Fraction; complete:boolean; brackets:number; ratios:Set<string>; members:string[]; intervals:{start:Fraction;end:Fraction}[] };
  const tuplets = new Map<string,FragmentTuplet>();
  const usedSources = new Set<string>(), segmentIds: string[] = [], xmlIds = new Set<string>(), serializer = new XMLSerializer();
  const walk = (node: Element): Element[] => [node, ...Array.from(node.childNodes).filter(value => value.nodeType === 1).flatMap(value => walk(value as Element))];
  for (const event of fragment.events) {
    if (event.structural && event.kind !== 'rest' || event.source && event.kind !== 'pitched') invalid();
    if (event.source) {
      if (!sources.get(event.source.group)?.has(event.source.note)) invalid();
      const key = JSON.stringify([event.source.group, event.source.note]);
      if (usedSources.has(key)) invalid(); usedSources.add(key);
    }
    let previous: Fraction | undefined, identity: string | undefined;
    let group:FragmentTuplet|undefined;
    let eventRatio:string|undefined;
    if (event.tuplet) {
      const start = rational(event.tuplet.start), end = rational(event.tuplet.end), template = element(event.tuplet.template, 'time-modification');
      const actual = Number(childText(template, 'actual-notes')), normal = Number(childText(template, 'normal-notes'));
      if (!Number.isSafeInteger(actual) || actual < 1 || !Number.isSafeInteger(normal) || normal < 1 || start.compare(end) >= 0 || start.abs().compare(100000) > 0 || end.abs().compare(100000) > 0) invalid();
      const first = event.segments[0]!, lane = lanes.get(first.lane)!;
      if (rational(first.at).compare(start) < 0 || rational(first.at).compare(end) >= 0) invalid();
      const key = JSON.stringify([lane.part, event.tuplet.staff, lane.voice, start.toFraction(), end.toFraction()]), ratio = `${actual}/${normal}`;
      group = tuplets.get(key);
      if (!group) { group = { start, end, complete: event.tuplet.complete, brackets:0, ratios:new Set(), members:[], intervals: [] }; tuplets.set(key, group); }
      else if (group.complete !== event.tuplet.complete) invalid();
      eventRatio=ratio;
    }
    if (event.structural && !event.tuplet?.complete) invalid();
    const tieNotes: ReturnType<typeof indexMusicXml>['notes'] extends Map<string, infer T> ? T[] : never = [];
    const last = event.segments.at(-1)!;
    const end = rational(last.at).add(last.duration);
    for (const [i, segment] of event.segments.entries()) {
      segmentIds.push(segment.id);
      const lane = lanes.get(segment.lane); if (!lane) invalid();
      const at = rational(segment.at), duration = rational(segment.duration), divisions = rational(segment.divisions);
      if (duration.compare(0) <= 0 || divisions.compare(0) <= 0 || at.abs().compare(100000) > 0 || duration.compare(100000) > 0 || previous && !previous.equals(at)) invalid();
      previous = at.add(duration);
      const node = element(segment.xml, 'note');
      if (node.getAttribute('id') !== segment.id) invalid();
      const columns: Element[] = [];
      if (segment.figuredBass) {
        if (child(node, 'chord')) invalid();
        const lengths = segment.figuredBass.map(column => {
          const figure = element(column.xml, 'figured-bass'), units = rational(column.divisions);
          if (units.compare(0) <= 0 || !child(figure, 'figure')) invalid();
          const { duration } = readFiguredBass(figure, units);
          if (!duration && child(figure, 'duration')) invalid();
          columns.push(figure);
          return duration ? new Fraction(duration) : undefined;
        });
        const next = event.segments.slice(i + 1).find(s => s.figuredBass);
        assertFigureDurations((next ? rational(next.at) : end).sub(at), lengths);
      }
      child(node, 'chord')?.parentNode?.removeChild(child(node, 'chord')!);
      const definition = fragment.parts.find(part => part.id === lane!.part)!;
      const score = `<score-partwise><part-list><score-part id="p"><part-name>P</part-name>${definition.instruments.join('')}</score-part></part-list><part id="p"><measure><attributes><divisions>${decimalText(divisions)}</divisions></attributes>${serializer.serializeToString(node)}</measure></part></score-partwise>`;
      const indexed = indexMusicXml(parseMusicXml(score)).notes.get(segment.id);
      if (!indexed || indexed.view.kind !== event.kind || !new Fraction(indexed.view.duration).equals(duration) || indexed.view.voice !== lane!.voice || indexed.view.staff !== lane!.staff) invalid();
      for (const nested of [node, ...columns].flatMap(walk)) {
        const ownIds = [(!nested.namespaceURI && !['instrument', 'play'].includes(nested.localName!)) ? nested.getAttribute('id') : null, nested.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'id')].filter((id): id is string => !!id);
        for (const id of ownIds) { if (xmlIds.has(id)) invalid(); xmlIds.add(id); }
        for (const attr of Array.from(nested.attributes)) if ((attr.namespaceURI || nested.namespaceURI) && /(?:ref|refs|href)$/iu.test(attr.localName ?? attr.name)) invalid();
        if (!nested.namespaceURI && ['instrument', 'play'].includes(nested.localName!) && nested.hasAttribute('id') && !declarations.get(lane!.part)!.instruments.has(nested.getAttribute('id')!)) invalid();
        if (!nested.namespaceURI && ['assess', 'wait', 'other-listen'].includes(nested.localName!) && nested.hasAttribute('player') && !declarations.get(lane!.part)!.players.has(nested.getAttribute('player')!)) invalid();
      }
      if (indexed!.view.pitch) {
        indexed!.view.midiPitch = pitchToMidi(indexed!.view.pitch, segment.context.transpose);
        if (event.source && (!Number.isInteger(indexed!.view.midiPitch) || indexed!.view.midiPitch < 0 || indexed!.view.midiPitch > 127)) invalid();
      }
      if (event.kind !== 'rest') {
        const current = JSON.stringify(tiePitchIdentity(indexed!));
        if (identity !== undefined && identity !== current) invalid();
        identity = current;
      }
      if (group && at.compare(group.end) < 0) {
        const modification = child(node, 'time-modification');
        if(!modification) return invalid();
        const counts=`${Number(childText(modification,'actual-notes'))}/${Number(childText(modification,'normal-notes'))}`;
        if(segment===event.segments[0] && eventRatio!==counts)invalid();
        group.brackets+=childElements(node,'notations').flatMap(c=>childElements(c,'tuplet')).filter(m=>m.getAttribute('type')==='start').length;
        const soundingRatio = timeModificationRatio(modification);
        if (!group.complete && event.segments.length > 1) {
          const written = childText(node, 'type') as NoteValue | undefined, dots = childElements(node, 'dot').length;
          if (written && NOTE_VALUES.includes(written) && dots <= 3 &&
              !durationBeats({ value: written, dots }).mul(soundingRatio).equals(duration)) invalid();
        }
        group.ratios.add(soundingRatio.toFraction());
        group.members.push(segment.id);
        group.intervals.push({ start: at.compare(group.start) < 0 ? group.start : at, end: at.add(duration).compare(group.end) > 0 ? group.end : at.add(duration) });
      }
      tieNotes.push(indexed!);
    }
    if (event.segments.some(segment => { const first = lanes.get(event.segments[0]!.lane)!, next = lanes.get(segment.lane)!; return first.part !== next.part || first.voice !== next.voice; })) invalid();
    if (event.kind !== 'rest') assertCompleteSourceTies(tieNotes);
    if (event.kind === 'rest' && event.segments.length !== 1) invalid();
  }
  if (segmentIds.length > 4096) invalid();
  const verifyMembers = [...tuplets.values()].filter(group => {
    if (!group.complete) return false;
    if (group.ratios.size > 1 || group.brackets > 1) return true;
    let through = group.start;
    for (const interval of group.intervals.sort((a,b) => a.start.compare(b.start))) {
      if (interval.start.compare(through) > 0) break;
      if (interval.end.compare(through) > 0) through = interval.end;
    }
    return !through.equals(group.end);
  });
  if (verifyMembers.length) {
    const source = clipboardSourceDocument(fragment), ownerOf = memberTuplets([...source.index.notes.values()],undefined,'outer');
    for (const expected of verifyMembers) {
      // A complete bracket can start or end on a continuation of an event attacking in another bracket.
      let owner;
      try { owner = ownerOf(source.index.notes.get(expected.members[0]!)!); } catch { return invalid(); }
      if (!owner || !owner.start.equals(expected.start.add(source.shift)) || !owner.end.equals(expected.end.add(source.shift)) ||
          (owner.group ? !owner.group.view.canReshape : expected.ratios.size > 1 || expected.brackets > 1) ||
          expected.members.some(id => !owner.members?.some(note => note.view.id === id))) invalid();
    }
  }
  unique(segmentIds);
  const all = new Set(segmentIds);
  if (!all.has(fragment.anchor) || !fragment.events.some(event => !event.structural && event.segments.some(segment => segment.id === fragment.anchor && rational(segment.at).equals(0)))) invalid();
  if (usedSources.size !== [...sources.values()].reduce((count, notes) => count + notes.size, 0)) invalid();
  const segmentMap = new Map(fragment.events.flatMap(event => event.segments.map(segment => [segment.id, segment] as const)));
  for (const relation of fragment.fixedRelations) {
    if (relation.endpoints.some(id => !all.has(id)) || new Set(relation.endpoints).size !== relation.endpoints.length) invalid();
    const endpoints = relation.endpoints.map(id => segmentMap.get(id)!);
    const firstLane = lanes.get(endpoints[0]!.lane)!;
    if (endpoints.some(segment => lanes.get(segment.lane)!.part !== firstLane.part)) invalid();
    for (const fixed of relation.fixed) {
      const at = rational(fixed.at), mark = element(fixed.xml, 'wavy-line');
      if (mark.getAttribute('type') !== 'continue' || at.compare(rational(endpoints[0]!.at)) < 0 || at.compare(rational(endpoints.at(-1)!.at)) > 0) invalid();
      const number = mark.getAttribute('number') ?? '1';
      endpoints.forEach((segment, i) => {
        const type = i === 0 ? 'start' : i === endpoints.length - 1 ? 'stop' : 'continue';
        const matches = walk(element(segment.xml, 'note')).filter(value => !value.namespaceURI && value.localName === 'wavy-line' && value.getAttribute('type') === type && (value.getAttribute('number') ?? '1') === number);
        if (matches.length !== 1) invalid();
      });
    }
  }
  const directions = fragment.directions && readPassageDirections(fragment, fragment.directions,
    xml => element(xml, 'direction'), destination);
  return { fragment, directions };
}
