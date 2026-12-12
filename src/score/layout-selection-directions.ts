import { uiMessage } from '../i18n/ui-message.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreMeasure } from './index.js';
import { globalDirectionMark, retainFineStop } from './layout-directions.js';
import { layoutDisplayStaff, layoutNoteSelected } from './layout-selection.js';
import { navigationSoundAttributes } from './part-navigation.js';
import { playbackFine } from './playback-fine.js';
import { playbackItinerary } from './playback-traversal.js';
import { playbackRuns } from './playback-clock.js';
import { measureTimeline } from './measure-timeline.js';
import { alternateControlStaff, localPlaybackPoints } from './playback-control-specs.js';
import { performancePosition } from './annotation-time.js';
import { voiceDirectionContext } from './voice-exchange-directions.js';
import { ScoreError, type ScoreLayoutPartSelection } from './types.js';
import { appendElement, child, childElements, childText, directText, replaceText } from './xml.js';

/** Only an executed numeric Fine changes the length of its original terminal notes. */
export function projectFineDurations(index:ReturnType<typeof indexMusicXml>, partSelections:ScoreLayoutPartSelection[]) {
  const root=index.measures[0]?.element.ownerDocument?.documentElement;
  if (!root || !Array.from(root.getElementsByTagNameNS(root.namespaceURI,'sound')).some(el=>el.hasAttribute('fine') && el.getAttribute('fine')!=='yes')) return;
  try {
    const clock=measureTimeline(index), path=playbackItinerary(clock), fine=playbackFine(index,clock,path,playbackRuns(path).at(-1));
    if (!fine) return;
    const ends=[...fine.ends.keys()].map(id=>index.notes.get(id)!.view);
    for (const marker of path.terminal.fine??[]) {
      const owners=ends.filter(n=>n.partId===marker.measure.partId && (!marker.voice || marker.voice===n.voice) && (marker.staff===undefined || marker.staff===n.staff));
      if (owners.length && owners.every(n=>!layoutNoteSelected({partSelections},n.partId,n.staff,n.voice))) retainFineStop(marker.sound);
    }
  } catch (reason) {
    // A score with unsupported playback navigation can still be read and engraved as written.
    if (!(reason instanceof ScoreError) || reason.code!=='unsupported-musicxml') throw reason;
  }
}

export function scopedCarrierReader(index:ReturnType<typeof indexMusicXml>, selection:ScoreLayoutPartSelection) {
  const {partId}=selection, layout={partSelections:[selection]};
  const directions=new Map(index.annotations.directions.map(d=>[d.element,d]));
  let evidence:ReturnType<typeof voiceDirectionContext>|undefined;
  return (element:Element)=>{
    const staff=child(element,'staff'), voice=childText(element,'voice');
    const native=staff ? Number(directText(staff)) : undefined;
    const mapped=native===undefined ? undefined : layoutDisplayStaff(layout,partId,native);
    let retained=native===undefined || mapped!==undefined;
    if (voice!==undefined) {
      if (native!==undefined) retained=layoutNoteSelected(layout,partId,native,voice);
      else {
        const direction=directions.get(element);
        const owners=direction && (evidence??=voiceDirectionContext(index)).staffOwners.get(direction);
        retained=selection.staves.some(row=>(!owners?.size || owners.has(row.staff)) && (!row.voices || row.voices.includes(voice)));
      }
    }
    const system=['only-top','also-top'].includes(element.getAttribute('system')??'');
    const systemPedal=system && childElements(element,'direction-type').some(type=>child(type,'pedal'));
    return {retained,system,systemPedal,native,mapped};
  };
}

export function projectScopedCarriers(index:ReturnType<typeof indexMusicXml>, measures:IndexedScoreMeasure[], selection:ScoreLayoutPartSelection) {
  const {partId}=selection, layout={partSelections:[selection]};
  const scope=scopedCarrierReader(index,selection);
  let clock:ReturnType<typeof measureTimeline>|undefined;
  for (const measure of measures) for (const entry of measure.entries) {
    const element=entry.node as Element;
    if (element.namespaceURI!==measure.element.namespaceURI || !['direction','harmony','forward'].includes(element.localName!)) continue;
    const staff=child(element,'staff');
    const {retained,system,systemPedal:pedal,native,mapped}=scope(element);
    if (retained) {
      if (staff && mapped!==native) replaceText(staff,String(mapped));
      continue;
    }
    if (element.localName==='harmony') { measure.element.removeChild(element); continue; }
    if (element.localName==='forward') {
      for (const field of [...childElements(element,'staff'),...childElements(element,'voice')]) element.removeChild(field);
      continue;
    }
    const sound=child(element,'sound');
    let destination:number|undefined;
    if (pedal) {
      clock??=measureTimeline(index);
      const points=localPlaybackPoints(element,clock.start(measure).add(entry.before),entry.divisions)
        .filter(p=>p.specs.invalidPedal || p.specs.pedals.some(control=>control.controller===64) || p.specs.instruments.length);
      const audible=points.map(p=>!alternateControlStaff(clock!,measure,p.at,element));
      const candidates=[undefined,...selection.staves.map(row=>row.staff)];
      const match=candidates.findIndex(staff=>{
        const probe=staff ? element.cloneNode(false) as Element : undefined;
        if (probe) appendElement(probe,'staff',String(staff));
        return points.every((p,i)=>audible[i]===!alternateControlStaff(clock!,measure,p.at,probe));
      });
      if (match<0) throw new ScoreError('invalid-edit',uiMessage(
        'Part {part}, measure {measure}, beat {beat}: the system pedal needs a surviving staff with the same playback scope.',
        {part:partId,measure:measure.measureIndex+1,beat:entry.before.toFraction()}));
      destination=candidates[match];
    }
    if (sound) {
      retainFineStop(sound);
      // Instrument changes have part/instrument scope; dynamics and pedals use the carrier staff.
      clock??=measureTimeline(index);
      const at=performancePosition(sound,clock.start(measure).add(entry.before),entry.divisions,element);
      const alternate=alternateControlStaff(clock,measure,at,element);
      for (const attr of Array.from(sound.attributes)) {
        if (!attr.namespaceURI && !(pedal && attr.name==='damper-pedal') && !['tempo','time-only','divisions','id',...navigationSoundAttributes].includes(attr.name)) sound.removeAttribute(attr.name);
      }
      for (const node of childElements(sound)) if (node.localName!=='offset' && (alternate || !['instrument-change','midi-instrument'].includes(node.localName!))) sound.removeChild(node);
      if (!sound.hasAttribute('tempo') && !sound.hasAttribute('damper-pedal') && !navigationSoundAttributes.some(name=>sound.hasAttribute(name)) &&
          !child(sound,'instrument-change') && !child(sound,'midi-instrument'))
        element.removeChild(sound);
    }
    for (const type of childElements(element,'direction-type')) {
      if (!system) for (const mark of childElements(type)) if (!globalDirectionMark(mark,element)) type.removeChild(mark);
      if (!childElements(type).length) element.removeChild(type);
    }
    for (const name of ['staff','voice','listening']) for (const field of childElements(element,name)) element.removeChild(field);
    if (destination!==undefined && staff) {
      replaceText(staff,String(layoutDisplayStaff(layout,partId,destination)!));
      element.insertBefore(staff,child(element,'sound')??null);
    }
    if (!child(element,'direction-type')) {
      if (!child(element,'sound')) { measure.element.removeChild(element); continue; }
      const type=appendElement(element,'direction-type');
      element.insertBefore(type,element.firstChild);
      appendElement(type,'other-direction').setAttribute('print-object','no');
    }
  }
}
