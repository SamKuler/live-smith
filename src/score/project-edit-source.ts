import Fraction from 'fraction.js';
import { staffTuningSlot } from './staff-tuning-slot.js';
import { claimField, mergeFieldClaims, type FieldClaims } from './project-field-claims.js';
import type { indexMusicXml } from './index.js';
import type { RetainedNotes } from './retained-note-segments.js';
import type { ProjectNode } from './project-notation.js';
import type { RoutedPitchEdit } from './layout-pitch-edits.js';
import { beginLeafScoreEdits } from './leaf-transaction.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { rational } from './rhythm-time.js';
import { measureKey, measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { ScoreError, type ScoreDocumentV2, type ScorePitchView, type ScoreEdit, type ScoreNoteInput, type WrittenPitch } from './types.js';

export function projectEditSource(document: ScoreDocumentV2, pitchView: ScorePitchView, originalNotation: () => ReturnType<typeof indexMusicXml>) {
  const zero = new Fraction(0), rewrites: RetainedNotes[] = [];
  let rebarred = false;
  const leaf = beginLeafScoreEdits(document,pitchView,{
    retained: notes => { rewrites.push(notes); },
    rebar() { rebarred = true; rebarTuningSlots(); },
  });
  let clockIndex: ReturnType<typeof leaf.readNotation>['index'] | undefined;
  let original: MeasureTimeline | undefined;
  const originalClock = () => original ??= measureTimeline(originalNotation());
  let clock: ReturnType<typeof measureTimeline>;
  function currentClock() {
    const { index } = leaf.readNotation();
    if (clockIndex !== index) { clock = measureTimeline(index); clockIndex = index; }
    return clock;
  }
  /** Follow the selected point through each edit's retained written intervals. */
  function noteMember(node: ProjectNode) {
    let id = node.localId, offset = node.cropOffset ?? zero;
    for (const rewrite of rewrites) {
      const retained = rewrite.get(id);
      if (!retained) continue;
      const at = offset.mul(retained.scale);
      const piece = retained.pieces.find(p => at.compare(p.offset) >= 0 && at.compare(p.offset.add(p.duration)) < 0);
      if (!piece) return;
      id = piece.id;
      offset = at.sub(piece.offset);
    }
    return {id,offset};
  }
  /** Use the real written chord of this host among the surviving created heads. */
  function chordMemberAt(created: readonly string[], host: ProjectNode) {
    const member = noteMember(host), {notes} = leaf.readNotation().index;
    if (!member) return;
    const leader = notes.get(member.id)?.chordLeaderId;
    if (!leader) return;
    let ids = created;
    for (const rewrite of rewrites)
      ids = ids.flatMap(id => rewrite.get(id)?.pieces.map(piece => piece.id) ?? [id]);
    const id = ids.find(id => notes.get(id)?.chordLeaderId === leader);
    if (id) return {id,offset:member.offset};
  }
  function entryUsesStrings(created: readonly string[], at: Fraction, inputs: readonly ScoreNoteInput[]) {
    const {notes} = leaf.readNotation().index, clock = currentClock();
    // Leaf entry feedback keeps input order and lists every written segment for each head.
    const attacks = created.map(id => notes.get(id)).filter(note => note && writtenNoteBeat(clock,note).equals(at));
    return inputs.every((input,i) => input.kind === 'unpitched' || input.string === undefined || attacks[i]?.view.tab?.string === input.string);
  }
  function applyChordAlias(created: readonly string[], edit: Extract<ScoreEdit,{type:'add-chord-note'}>, host: ProjectNode) {
    const member = chordMemberAt(created,host);
    if (!member) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
    const {offset} = member;
    const input = edit.input;
    if (input.kind === 'unpitched') {
      leaf.applyOne({ type: 'set-unpitched', noteId: member.id, input });
      return;
    }
    const correction: RoutedPitchEdit & {requestedTabString?: number} = input.kind === 'pitched'
      ? { type: 'set-pitch', noteId: member.id, pitch: input.pitch, ...(input.string !== undefined ? {requestedTabString: input.string} : {}),
        ...(!offset.equals(0) ? {sourcePitchOffset: offset.toFraction()} : {}) }
      : { type: 'set-tab', noteId: member.id, string: input.string, fret: input.fret };
    leaf.applyOne(correction);
  }
  type Tuning = Extract<ScoreEdit, {type: 'set-staff-tuning'}>;
  const pitchValue = (pitch: WrittenPitch | null | undefined) => pitch ? [pitch.step,pitch.alter ?? 0,pitch.octave] : null;
  interface Slot { position: Tuning['position']; beat: Fraction; side: 'start' | 'end'; fields: FieldClaims }
  type Slots = Map<string,Slot>;
  let tuningSlots: Slots = new Map();
  function slotAt(slots: Slots, position: Tuning['position'], clock: MeasureTimeline) {
    const {partId,staff,measureIndex,offset} = position;
    const key = JSON.stringify([partId,staff,measureIndex,offset]);
    const previous = slots.get(key);
    if (previous) return previous;
    const bar = clock.measureMap.get(measureKey(partId,measureIndex))!;
    const slot: Slot = {position, beat:clock.start(bar).add(offset), side:bar.span.equals(offset) ? 'end' : 'start', fields:new Map()};
    slots.set(key,slot);
    return slot;
  }
  function rebarTuningSlots() {
    if (!tuningSlots.size) return;
    const clock = currentClock(), next: Slots = new Map();
    const origins = new Map<Slot,FieldClaims[]>();
    for (const slot of tuningSlots.values()) {
      const {partId,staff} = slot.position;
      const where = clock.locate(partId,slot.beat,slot.side);
      if (where.kind !== 'measure') continue;
      // An attribute inside a merged bar belongs to the right piece if a later cut lands on its beat.
      const current = slotAt(next,{partId,staff,measureIndex:where.measure.measureIndex,offset:where.offset.toFraction()},clock);
      const groups = origins.get(current) ?? [];
      groups.push(slot.fields);
      origins.set(current,groups);
    }
    for (const [slot,groups] of origins) {
      let notation: ReturnType<typeof staffTuningSlot> | undefined;
      slot.fields = mergeFieldClaims(groups,field => {
        notation ??= staffTuningSlot(leaf.readNotation().index,slot.position);
        if (field === 'capo') return notation.capos.length ? notation.setup?.capo ?? null : null;
        const string = Number(field);
        return notation.tunings.has(string) ? pitchValue(notation.setup?.pitches?.[string - 1]) : null;
      });
    }
    tuningSlots = next;
  }
  function claimTuning(edit: Tuning, visit: string) {
    const {fields} = slotAt(tuningSlots,edit.position,currentClock());
    for (const {string,pitch} of edit.strings ?? [])
      claimField(fields,String(string),pitchValue(pitch),visit);
    if (edit.capo !== undefined) claimField(fields,'capo',edit.capo,visit);
  }
  function position(edit: ScoreEdit) {
    return rebarred ? reanchorProjectEdit(edit, originalClock(), currentClock()) : { edit, forClaims: (native: ScoreEdit) => native };
  }
  return { ...leaf, currentClock, noteMember, chordMemberAt, entryUsesStrings, applyChordAlias, claimTuning, position };
}
export type ProjectEditSource = ReturnType<typeof projectEditSource>;

/** Restore each source-space position of an admitted command after a preceding edit moved its barlines. */
function reanchorProjectEdit(edit:ScoreEdit, original:MeasureTimeline, current:MeasureTimeline) {
  const command=cloneJsonValue(edit);
  const positions: { path: string[]; measureIndex: number; offset?: string }[] = [];
  function visit(value:unknown, path: string[]) {
    if(!value || typeof value!=='object')return;
    if ('partId' in value && typeof value.partId==='string' && 'measureIndex' in value && typeof value.measureIndex==='number' && 'location' in value && (value.location==='left' || value.location==='right')) {
      const bar=original.measureMap.get(measureKey(value.partId,value.measureIndex));
      if(!bar) throw new ScoreError('invalid-edit','Choose an existing measure boundary.');
      const right=value.location==='right', at=original.start(bar).add(right?bar.span:0);
      const where=current.locate(value.partId,at,right?'end':'start');
      if(where.kind!=='measure' || !where.offset.equals(right?where.measure.span:0)) throw new ScoreError('invalid-edit','The meter change moved this barline into a measure.');
      if (value.measureIndex !== where.measure.measureIndex) positions.push({path,measureIndex:value.measureIndex});
      value.measureIndex=where.measure.measureIndex;
    }
    if('partId' in value && typeof value.partId==='string' && 'measureIndex' in value && typeof value.measureIndex==='number' &&
       'offset' in value && typeof value.offset==='string') {
      const bar=original.measureMap.get(measureKey(value.partId,value.measureIndex));
      if(!bar)throw new ScoreError('invalid-edit','Choose an existing score measure.');
      const offset=rational(value.offset), at=original.start(bar).add(offset);
      const where=current.locate(value.partId,at,offset.equals(bar.span)?'end':'start');
      if(where.kind!=='measure')throw new ScoreError('invalid-edit','Choose a declaration position within the measure.');
      if (value.measureIndex !== where.measure.measureIndex || value.offset !== where.offset.toFraction())
        positions.push({path,measureIndex:value.measureIndex,offset:value.offset});
      value.measureIndex=where.measure.measureIndex;value.offset=where.offset.toFraction();
    }
    for(const [key,nested] of Object.entries(value))visit(nested,[...path,key]);
  }
  visit(command,[]);
  return { edit:command, forClaims(native: ScoreEdit) {
    if (!positions.length) return native;
    const result = cloneJsonValue(native);
    for (const {path,measureIndex,offset} of positions) {
      let node = result as unknown as Record<string,unknown>;
      for (const key of path) node = node[key] as Record<string,unknown>;
      node.measureIndex = measureIndex;
      if (offset !== undefined) node.offset = offset;
    }
    return result;
  } };

}
