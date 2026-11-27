import type test from 'node:test';
import { importScoreDocument } from '../../../../src/score/document.js';
import type { ScoreOwnerEdit } from '../../../../src/score/types.js';
import type { ScoreWorkspaceState } from '../../../../src/score/workspace-state.js';
import type { ScoreWorkspaceActions } from '../../../../src/ui/client/score/workspace.js';
import { scoreWorkspaceHarness } from './workspace.js';

export function markedState() {
  const pitch = '<pitch><step>D</step><octave>4</octave></pitch>';
  const tab = '<notations><technical><string>2</string><fret>3</fret></technical></notations>';
  function note(id: string, extra = '') {
    return '<note id="' + id + '">' + pitch + '<duration>1</duration>' + extra + '<voice>1</voice><type>quarter</type><notehead parentheses="yes">normal</notehead>' + tab + '</note>';
  }
  const document = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning><capo>5</capo></staff-details></attributes>' + note('first','<tie type="start"/>') + note('tail','<tie type="stop"/>') + note('other') + note('plain') + '</measure></part></score-partwise>');
  const mark = {sourceId: 'second', localNoteId: 'other', measureIndex: 0, staff: 1};
  const state: ScoreWorkspaceState = {
    document: {...document, version: 1, pitchView: 'written', sourceFingerings: {tail: mark, other: {...mark, localNoteId: 'first'}}},
    sources: [{id: 'first', title: 'Guitar'}, {id: 'second', title: 'Guitar'}],
    canUndo: false, canRedo: false,
  };
  return {state, document};
}

export async function markedWorkspace(t: test.TestContext, actions: Partial<ScoreWorkspaceActions> = {}) {
  const {state, document} = markedState();
  const calls: (readonly ScoreOwnerEdit[])[] = [];
  const h = await scoreWorkspaceHarness(t, document, undefined, { workspace: state, actions: {
    async sourceView(id) { return id ? {...state, sourceId: id, document: {...document, version: 1, pitchView:'written'}} : state; },
    async edit(edits) { calls.push(JSON.parse(JSON.stringify(edits))); throw new Error('Rejected'); },
    async history() { return state; }, ...actions,
  }});
  await h.view.whenIdle();
  return {...h, state, commands: calls, ...propertyControls(h)};
}

export function propertyControls(h: Awaited<ReturnType<typeof scoreWorkspaceHarness>>) {
  const field = (name: string) => h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>('[name="' + name + '"]')!;
  const set = (name: string, value: string, event = 'input') => {
    const node = field(name); node.value = value; node.dispatchEvent(new h.dom.window.Event(event, {bubbles: true}));
  };
  return { field, set, submit: () => h.view.element.querySelector('form')!.dispatchEvent(new h.dom.window.Event('submit', {bubbles: true, cancelable: true})) };
}
