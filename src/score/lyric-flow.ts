import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { type indexMusicXml, type IndexedScoreNote } from './index.js';
import { lyricAttacks, type LyricSlot } from './lyric-attacks.js';
import { lyricExtensions, lyricVerse, plainLyricEndpoint } from './lyric-relations.js';
import { lyricTokens } from './lyric-text.js';
import { noteViewPosition, printedBeat } from './position-label.js';
import type { Syllabic } from './annotation-types.js';
import { child, childElements, childText, xmlAddressOwners, xmlReferenceTokens } from './xml.js';
import { MAX_SCORE_EDIT_COMMANDS, ScoreError, type LyricFlowEdit } from './types.js';

export interface LyricValue { text?: string; syllabic?: Syllabic; extend?: 'start' | 'continue' | 'stop' }
export interface LyricWrite { note: IndexedScoreNote; verse: string; value: LyricValue | null; existing?: Element | undefined; previous?: string | undefined }
export interface LyricRow { verse: string; tail: number; placements: { slot: LyricSlot; value: LyricValue; end?: LyricSlot }[] }
type Index = ReturnType<typeof indexMusicXml>;
const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('invalid-edit', message); };
export function lyricLocation(note: IndexedScoreNote, index: Index) {
  return printedBeat(index, noteViewPosition(index.view, note.view));
}
/** Planning uses the same native XML and written clock in the preview and the ScoreOwner transaction. */
export function planLyricFlow(index: Index, edit: LyricFlowEdit, range = lyricAttacks(index,edit.target)) {
  if (edit.verses.reduce((n,v) => n + v.text.length + v.verse.length, 0) > 1024 * 1024) fail('The lyric text exceeds the score request limit.');
  const { slots, slotFor, eligible, ties } = range;
  if (!eligible.length) fail('Choose a pitched attack for the lyrics.');
  const allowed = new Set(eligible);
  function sustain(slot: LyricSlot) {
    const members = new Map<LyricSlot, IndexedScoreNote>();
    for (const note of ties.groups.get(slot.carrier.view.id)!) {
      const point = slotFor.get(note);
      if (!point?.inRhythm) break;
      members.set(point,note);
    }
    return members;
  }
  const extensions = lyricExtensions(index), writes: LyricWrite[] = [], rows: LyricRow[] = [];
  const verses = new Set<string>();
  let references: Set<string> | undefined, addresses: Map<string, Element | null> | undefined, planned = 0;
  function indexAddresses() {
    if (addresses) return;
    const elements = Array.from(eligible[0]!.carrier.element.ownerDocument!.getElementsByTagName('*'));
    addresses = xmlAddressOwners(elements); references = new Set<string>();
    for (const element of elements) for (const attribute of Array.from(element.attributes))
      for (const { id } of xmlReferenceTokens(element, attribute)) references.add(id);
  }
  function disposable(element: Element, allowed: string[], text = false) {
    if (!Array.from(element.attributes).every(attr => !attr.namespaceURI && allowed.includes(attr.name))) return false;
    if (element.hasAttribute('id')) { indexAddresses(); if (references!.has(element.getAttribute('id')!)) return false; }
    return Array.from(element.childNodes).every(node => (node.nodeType === 3 || node.nodeType === 4) && (text || !node.nodeValue?.trim()));
  }
  const oldLyrics = new Map<string, Map<LyricSlot, { note: IndexedScoreNote; element: Element }[]>>();
  for (const slot of slots) for (const note of slot.members) for (const element of childElements(note.element, 'lyric')) {
    const verse = lyricVerse(element), bySlot = oldLyrics.get(verse) ?? new Map();
    const list = bySlot.get(slot) ?? []; list.push({ note, element }); bySlot.set(slot,list); oldLyrics.set(verse,bySlot);
  }
  for (const { verse, text } of edit.verses) {
    if (!verse || /\s/u.test(verse) || verses.has(verse)) fail('Choose a unique verse number without whitespace for each lyric row.');
    verses.add(verse);
    const tokens = lyricTokens(text, verse), overflow = tokens[eligible.length];
    if (overflow) fail(uiMessage('Verse {verse}: no attack for “{token}”.',{verse,token:'text' in overflow ? overflow.text : '_'}));
    const row: LyricRow = { verse, tail: eligible.length - tokens.length, placements: [] };
    const desired = new Map<LyricSlot,{value: LyricValue; owner: IndexedScoreNote} | null>(), covered = new Set<LyricSlot>();
    const at = (slot: LyricSlot) => ({verse,position:lyricLocation(slot.carrier,index)});
    const relationError = (slot: LyricSlot) => fail(uiMessage('Verse {verse}, {position}: include the complete lyric word or extension, or edit its annotation.',at(slot)));
    const inspect = (slot: LyricSlot) => { if (slot.ambiguous) fail(uiMessage('Verse {verse}, {position}: resolve the overlapping notes or ties.',at(slot))); };
    const old = oldLyrics.get(verse);
    function put(slot: LyricSlot, value: LyricValue, owner = slot.carrier) {
      if (!desired.has(slot) && ++planned > MAX_SCORE_EDIT_COMMANDS) fail('Split the lyric flow into smaller batches.');
      desired.set(slot,{value,owner});
    }
    for (const [i,token] of tokens.entries()) {
      if ('extend' in token) continue;
      const slot = eligible[i]!, placement: LyricRow['placements'][number] = {slot,value:{...token}};
      inspect(slot); put(slot,placement.value); row.placements.push(placement);

      let last = i;
      while (last+1<tokens.length && 'extend' in tokens[last+1]!) last++;
      const allocated = eligible.slice(i,last+1);
      const carriers = new Map<LyricSlot,IndexedScoreNote>();
      let end = slot;
      for (const [j,attack] of allocated.entries()) {
        inspect(attack); covered.add(attack);
        const nextAttack = allocated[j+1], terminalExtension = last>i && !nextAttack;
        for (const [point,member] of sustain(attack)) {
          if (nextAttack && point.index>=nextAttack.index) break;
          if (point !== attack && point.attack) {
            if (!terminalExtension) break;
            if (!allowed.has(point)) fail(uiMessage('Verse {verse}, {position}: select the attack at the tied lyric ending.',at(point)));
          }
          carriers.set(point,member); covered.add(point); end=point;
        }
      }
      if (last>i) {
        const following = eligible[last+1];
        if (tokens[last+1] && following && following.index<=end.index)
          fail(uiMessage('Verse {verse}, {position}: the tied ending overlaps the next syllable.',at(following)));
        let previous: IndexedScoreNote | undefined;
        for (const point of slots.slice(slot.index,end.index+1)) {
          if (!point.inRhythm) { if (old?.has(point)) relationError(point); continue; }
          inspect(point);
          const member = carriers.get(point);
          if (!member || previous && !new Fraction(previous.view.at).add(previous.view.duration).equals(point.at))
            fail(uiMessage('Verse {verse}, {position}: an extension needs consecutive sounding notes.',at(point)));
          if (point===slot) placement.value.extend='start';
          else put(point,{extend:point===end?'stop':'continue'},member);
          previous=member;
        }
        placement.end = end;
      }
    }
    // Unselected attacks can lie between syllables only while the verse has no intervening lyric there.
    if (old) for (let i = 1; i < row.placements.length; i++) {
      const current = row.placements[i]!, previous = row.placements[i-1]!;
      if (current.value.syllabic !== 'middle' && current.value.syllabic !== 'end') continue;
      for (let n = previous.slot.index+1; n < current.slot.index; n++) if (old.has(slots[n]!))
        fail(uiMessage('Verse {verse}, {position}: include the complete lyric word or extension, or edit its annotation.',at(slots[n]!)));
    }
    const firstSlot = eligible[0]!;
    function protect(start: number, end: number, complete: boolean, points: LyricSlot[], cleanExtensions = false) {
      const interval = slots.slice(Math.max(0,start),end+1);
      if (!interval.some(s => desired.has(s))) return;
      const wordMembers = new Set(points);
      const sameWord = complete && !cleanExtensions && points.every(point => {
        const existing = old?.get(point), target = desired.get(point)?.value;
        return existing?.length === 1 && target?.text === childText(existing[0]!.element,'text') && target?.syllabic === childText(existing[0]!.element,'syllabic');
      }) && interval.every(point => !desired.has(point) || wordMembers.has(point));
      if (!sameWord) {
        const outside = interval.find(point => (point.inRhythm || old?.has(point)) && !covered.has(point));
        if (!complete || outside) relationError(outside ?? points[0] ?? firstSlot);
      }
      if (cleanExtensions) for (const point of points) if (!desired.has(point)) {
        const content = old?.get(point);
        if (content?.length !== 1 || child(content[0]!.element,'text')) relationError(point);
        desired.set(point,null);
      }
    }
    if (old) {
      const entries = [...old.entries()];
      const neighbors = new Map<LyricSlot,{left:number;right:number}>();
      let left = -1, right = slots.length;
      for (const [point,lyrics] of entries) {
        neighbors.set(point,{left,right});
        if (lyrics.some(l => child(l.element,'text'))) left = point.index;
      }
      for (let i=entries.length-1;i>=0;i--) {
        const [point,lyrics] = entries[i]!;
        neighbors.get(point)!.right = right;
        if (lyrics.some(l => child(l.element,'text'))) right = point.index;
      }
      for (const span of extensions.spans) {
        if (lyricVerse(span[0]!.element.parentNode as Element) !== verse) continue;
        const points = span.map(e => slotFor.get(e.note)), local = points.filter((p): p is LyricSlot => !!p);
        if (!local.length) continue;
        const first = local[0]!, last = local.at(-1)!;
        if (local.length !== points.length) {
          const startAt = new Fraction(span[0]!.note.view.at), endAt = new Fraction(span.at(-1)!.note.view.at);
          if ([...desired.keys()].some(s => s.at.compare(startAt) >= 0 && s.at.compare(endAt) <= 0)) relationError(first);
        } else protect(first.index,last.index,true,local,true);
      }
      for (const endpoint of extensions.unresolved) {
        const slot = slotFor.get(endpoint.note);
        if (slot && lyricVerse(endpoint.element.parentNode as Element) === verse) {
          const {left,right} = neighbors.get(slot)!;
          protect(endpoint.type === 'start' ? slot.index : Math.max(0,left), endpoint.type === 'stop' ? slot.index : right - 1,false,[slot]);
        }
      }
      let word: LyricSlot[] = [], completeStart = false, wordStart = 0;
      const finish = (end:number, complete:boolean) => { if (word.length) protect(wordStart,end,complete && completeStart,word); word=[]; };
      for (const [point, lyrics] of entries) {
        if (lyrics.some(l => child(l.element,'extend') && !child(l.element,'extend')!.hasAttribute('type'))) {
          protect(point.index,neighbors.get(point)!.right-1,false,[point]);
        }
        if (!lyrics.some(l => child(l.element,'text'))) continue;
        const syllable = childText(lyrics[0]!.element,'syllabic');
        if (syllable !== 'middle' && syllable !== 'end') finish(point.index-1,false);
        if (syllable === 'begin') { word = [point]; wordStart=point.index; completeStart = true; }
        if (syllable === 'middle' || syllable === 'end') {
          if (!word.length) { word=[point]; wordStart=neighbors.get(point)!.left+1; completeStart=false; } else word.push(point);
          if (syllable === 'end') finish(point.index,true);
        }
      }
      finish(slots.length-1,false);
    }
    for (const [slot, planned] of desired) {
      const value = planned?.value ?? null;
      const existing = old?.get(slot) ?? [];
      const complex = () => fail(uiMessage('Verse {verse}, {position}: edit this imported lyric through its individual annotation.',at(slot)));
      if (existing.length > 1) complex();
      const previous = existing[0], element = previous?.element;
      if (element) {
        indexAddresses();
        if (addresses!.get(element.getAttribute('id')!) !== element) complex();
        const texts = childElements(element,'text'), syllables = childElements(element,'syllabic'), ext = childElements(element,'extend');
        if (texts.length > 1 || syllables.length > 1 || ext.length > 1 || ['humming','laughing','elision'].some(k => child(element,k)) ||
          !texts.length && !ext.length || previous!.note.view.kind !== 'pitched') complex();
        const previousOwner = previous!.note;
        // A standalone syllable may stay on another attacking head. Each extension endpoint belongs to its planned sustain.
        const keepTextOwner = value?.text !== undefined && !value.extend && ties.groups.get(previousOwner.view.id)?.[0] === previousOwner;
        const owner = planned && !keepTextOwner ? planned.owner : previousOwner;
        if (owner !== previousOwner) {
          const fields = new Set([...texts,...syllables,...ext]);
          if (references!.has(element.getAttribute('id')!) || Array.from(element.attributes).some(a => a.namespaceURI || !['id','number'].includes(a.name)) ||
              Array.from(element.childNodes).some(n => n.nodeType === 1 ? !fields.has(n as Element) : n.nodeType !== 3 || n.nodeValue?.trim())) complex();
        }
        const oldText = childText(element,'text'), oldSyllable = childText(element,'syllabic'), oldExtend = ext[0]?.getAttribute('type') ?? undefined;
        if (value && owner === previousOwner && oldText === value.text && oldSyllable === value.syllabic && oldExtend === value.extend) continue;
        if (!value?.text && (texts.some(e => !disposable(e,[],true)) || syllables.some(e => !disposable(e,[],true)))) complex();
        if (!value?.extend && ext.some(e => !disposable(e,['type']))) complex();
        if (!value && (!ext[0] || !plainLyricEndpoint(element,ext[0]) || references!.has(element.getAttribute('id')!))) complex();
        writes.push({ note: owner, verse, value, existing: element, previous: oldText ?? oldExtend ?? '_' });
      } else if (planned) writes.push({note:planned.owner,verse,value:planned.value});
    }
    rows.push(row);
  }
  return { rows, writes };
}
