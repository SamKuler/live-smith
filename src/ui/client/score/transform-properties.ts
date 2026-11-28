import { scoreMeasureChoices } from './property-fields.js';
import Fraction from 'fraction.js';
import { type indexMusicXml } from '../../../score/index.js';
import { child, childElements, childText } from '../../../score/xml.js';
import { type ScoreEventLane, type ScoreEventLaneMapping, type ScoreEventTransform, type ScorePosition } from '../../../score/types.js';
import { positionBeatType, positionContext, positionMeasure } from './rhythm-context.js';
import { isImeKeyboardEvent } from '../ime-keyboard.js';
import { scorePartLabel, scoreNameLabels, disambiguateScoreLabels } from './labels.js';

const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
const laneKey = (lane: ScoreEventLane) => JSON.stringify([lane.partId, lane.voice, lane.staff]);

export function createScoreSnap(value: string, changed: (value: string) => void) {
  const label = document.createElement('label'), caption = document.createElement('span'), select = document.createElement('select');
  caption.dataset.label = 'Snap'; caption.textContent = t('Snap'); select.name = 'score-snap';
  for (const [value, text] of [['1', 'Quarter note'], ['1/2', 'Eighth note'], ['1/4', 'Sixteenth note'], ['1/3', 'Eighth-note triplet'], ['1/6', 'Sixteenth-note triplet']]) {
    const option = document.createElement('option'); option.value = value!; option.dataset.label = text; option.textContent = t(text!); select.append(option);
  }
  select.value = value; select.addEventListener('change', () => changed(select.value)); label.append(caption, select);
  return { element: label, select };
}

/** Fields own the draft; workspace owns the document revision and the single submission. */
export function createTransformProperties(options: {
  index: ReturnType<typeof indexMusicXml>; edit: ScoreEventTransform & { target: { partId: string; measureIndex: number; offset: string } }; snap: string; count: number;
  onSnap(value: string): void; onSubmit(): void; onCancel(): void;
}) {
  const element = document.createElement('div'); element.className = 'score-transform-properties';
  const controls: (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[] = [];
  const group = document.createElement('div'); group.className = 'score-property-group'; element.append(group);
  const index = options.index, anchor = index.notes.get(options.edit.anchorNoteId)!.view;
  const sources = [...new Map(options.edit.noteIds.map(id => { const note = index.notes.get(id)!.view; return [laneKey(note), { partId: note.partId, voice: note.voice, staff: note.staff }]; })).values()];
  function label(text: string, control: HTMLElement, parent = group) {
    const label = document.createElement('label'), span = document.createElement('span'); span.dataset.label = text; span.textContent = t(text); label.append(span, control); parent.append(label); return span;
  }
  function input(name: string, value: string, caption: string, type = 'text', parent = group) {
    const node = document.createElement('input'); node.name = `transform-${name}`; node.value = value; node.type = type; node.required = true; controls.push(node); label(caption, node, parent); return node;
  }
  function select(name: string, values: readonly (readonly [string, string])[], value: string, caption: string, parent = group, localized = false) {
    const node = document.createElement('select'); node.name = `transform-${name}`;
    for (const [id, text] of values) { const option = document.createElement('option'); option.value = id; if (localized) option.dataset.label = text; option.textContent = localized ? t(text) : text; node.append(option); }
    node.value = value; controls.push(node); label(caption, node, parent); return node;
  }
  function details(text: string) {
    const node = document.createElement('details'); node.className = 'score-position'; const summary = document.createElement('summary'); summary.dataset.label = text; summary.textContent = t(text);
    const body = document.createElement('div'); body.className = 'score-position-fields'; node.append(summary, body); element.append(node); return { node, body };
  }
  const title = document.createElement('output'); title.dataset.label = options.edit.mode === 'move' ? 'Move selected notes' : 'Copy selected notes'; title.textContent = t(title.dataset.label); group.append(title);
  const count = document.createElement('output'); count.className = 'score-selection-count'; group.append(count);
  const translateCount = () => { count.textContent = window.LiveSmithI18n?.t('{count} selected', { count: String(options.count) }) ?? `${options.count} selected`; }; translateCount();
  const measure = select('measure', [], '', 'Measure');
  const choices = scoreMeasureChoices(measure, { allowEnd: true });
  const syncMeasure = (partId: string, value?: string) => choices(index.view.parts.find(part => part.id === partId), value);
  syncMeasure(options.edit.target.partId, String(options.edit.target.measureIndex + 1));
  const beat = input('beat', '1', 'Beat');
  const snap = createScoreSnap(options.snap, options.onSnap); controls.push(snap.select); group.append(snap.element);
  const apply = document.createElement('button'), cancel = document.createElement('button');
  for (const [node, text, action] of [[apply, 'Apply', options.onSubmit], [cancel, 'Cancel', options.onCancel]] as const) { node.type = 'button'; node.className = 'secondary'; node.dataset.label = text; node.textContent = t(text); node.addEventListener('click', action); controls.push(node); group.append(node); }
  const mapping = details(sources.length > 1 ? 'Destination lanes' : 'Part and voice'); mapping.node.open = sources.length > 1;
  const parts = index.view.parts.map(part => [part.id, scorePartLabel(index.view.parts, part.id)] as const);
  const rows = sources.map((source, i) => {
    const row = document.createElement('div'); row.className = 'score-property-group'; mapping.body.append(row);
    const origin = document.createElement('output');
    const translateSource = () => { origin.textContent = `${scorePartLabel(index.view.parts, source.partId)} · ${t('Voice')} ${source.voice} · ${t('Staff')} ${source.staff}`; };
    if (sources.length > 1) { translateSource(); row.append(origin); }
    const initial = options.edit.lanes?.find(value => laneKey(value.from) === laneKey(source))?.to ?? source;
    const part = select(`part-${i}`, parts, initial.partId, 'Part', row);
    const voice = input(`voice-${i}`, initial.voice, 'Voice', 'text', row);
    const staff = input(`staff-${i}`, String(initial.staff), 'Staff', 'number', row); staff.min = '1'; staff.step = '1';
    const instrument = select(`instrument-${i}`, [], '', 'Instrument', row);
    function sync() {
      const declared = childElements(child(index.measures[0]!.element.ownerDocument!.documentElement!, 'part-list')!, 'score-part').find(value => value.getAttribute('id') === part.value)!;
      const values = childElements(declared, 'score-instrument');
      const names = disambiguateScoreLabels([t('Keep instrument references'), ...scoreNameLabels('instrument', values.map(value => childText(value, 'instrument-name')))]);
      const previous = instrument.value;
      instrument.replaceChildren(...[['', names[0]!], ...values.map((value, index) => [value.getAttribute('id')!, names[index + 1]!])].map(([id, text]) => { const option = document.createElement('option'); option.value = id!; option.textContent = text!; return option; }));
      instrument.value = [...instrument.options].some(value => value.value === previous) ? previous : '';
      instrument.closest('label')!.hidden = values.length < 2;
      const position = { partId: part.value, measureIndex: Number(measure.value) - 1, offset: '0', staff: Number(staff.value), voice: voice.value };
      staff.max = String(positionContext(index, position)?.staffCount ?? 0);
    }
    part.addEventListener('change', () => {
      if (laneKey(source) === laneKey(anchor)) syncMeasure(part.value);
      rows.forEach(row => row.sync()); updateBeatLabel();
    }); sync();
    function translate() {
      translateSource();
      for (const option of part.options) option.textContent = scorePartLabel(index.view.parts, option.value);
      const declared = childElements(child(index.measures[0]!.element.ownerDocument!.documentElement!, 'part-list')!, 'score-part').find(value => value.getAttribute('id') === part.value)!;
      const values = childElements(declared, 'score-instrument');
      const names = disambiguateScoreLabels([t('Keep instrument references'), ...scoreNameLabels('instrument', values.map(value => childText(value, 'instrument-name')))]);
      for (const [index, name] of names.entries()) instrument.options[index]!.textContent = name;
    }
    return { source, part, voice, staff, instrument, sync, translate };
  });
  const anchorRow = rows.find(row => laneKey(row.source) === laneKey(anchor))!;
  function target(): ScorePosition { return { partId: anchorRow.part.value, measureIndex: Number(measure.value) - 1, offset: '0', voice: anchorRow.voice.value.trim(), staff: Number(anchorRow.staff.value) }; }
  function updateBeatLabel() {
    const where = target(), unit = positionBeatType(index, where), span = beat.closest('label')!.querySelector('span')!;
    span.dataset.label = unit ? 'Beat (1/{unit})' : 'Quarter beat'; span.textContent = window.LiveSmithI18n?.t(span.dataset.label, { unit: String(unit) }) ?? (unit ? `Beat (1/${unit})` : 'Quarter beat');
  }
  beat.value = new Fraction(options.edit.target.offset).mul(positionBeatType(index, target()) ?? 4).div(4).add(1).toFraction(); updateBeatLabel();
  const pitchDetails = details('Pitch interval'); pitchDetails.node.hidden = !options.edit.noteIds.some(id => index.notes.get(id)!.view.kind === 'pitched');
  const basis = select('pitch-basis', [['preserve', 'Keep sounding pitch'], ['sounding', 'Sounding interval'], ['written', 'Interval on score']], 'preserve', 'Pitch handling', pitchDetails.body, true);
  const chromatic = input('chromatic', '0', 'Semitone change', 'number', pitchDetails.body); chromatic.step = 'any';
  const diatonic = input('diatonic', '0', 'Diatonic step change', 'number', pitchDetails.body); diatonic.step = '1';
  function pitchVisibility() { chromatic.closest('label')!.hidden = diatonic.closest('label')!.hidden = basis.value === 'preserve'; }
  basis.addEventListener('change', pitchVisibility); pitchVisibility();
  measure.addEventListener('change', () => { rows.forEach(row => row.sync()); updateBeatLabel(); });
  element.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.ctrlKey && !event.metaKey && !event.altKey && !isImeKeyboardEvent(event)) { event.preventDefault(); event.stopPropagation(); options.onSubmit(); } });
  return {
    element,
    command(): ScoreEventTransform {
      const where = target(), offset = new Fraction(beat.value).sub(1).mul(4).div(positionBeatType(index, where) ?? 4), found = positionMeasure(index, where);
      if (!found || offset.compare(0) < 0 || offset.compare(found.span) > 0 || (where.measureIndex > found.measureIndex && !offset.equals(0))) throw new Error('Choose an exact beat position within this measure.');
      if (!controls.filter(node => !node.closest('[hidden]')).every(node => node.reportValidity())) throw new Error('Choose an exact beat position within this measure.');
      const lanes: ScoreEventLaneMapping[] = rows.map(row => ({ from: row.source, to: { partId: row.part.value, voice: row.voice.value.trim(), staff: Number(row.staff.value), ...(row.instrument.value ? { instrumentId: row.instrument.value } : {}) } }));
      const identity = lanes.every(value => laneKey(value.from) === laneKey(value.to) && !value.to.instrumentId);
      return { ...options.edit, target: { partId: where.partId, measureIndex: where.measureIndex, offset: offset.toFraction() }, ...(identity ? {} : { lanes }), ...(basis.value !== 'preserve' ? { pitch: { basis: basis.value as 'sounding' | 'written', chromatic: Number(chromatic.value), diatonic: Number(diatonic.value) } } : {}) };
    },
    focus() { measure.focus(); },
    setBusy(value: boolean) { for (const control of controls) control.disabled = value; },
    translate() { translateCount(); syncMeasure(anchorRow.part.value); rows.forEach(row => row.translate()); updateBeatLabel(); },
    dispose() { element.remove(); },
  };
}
