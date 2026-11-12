import type { InteractiveToolState, ToolMidiView } from '../../tools/author-contract.js';
import { createMidiPreview, isScoreView } from './midi-preview.js';
import { exportToolScore, type ToolScoreExportRequest } from './tool-score-export.js';

/** The same state-bound note view is used in the trusted window and authored tool frames. */
export function createToolMidiPreview({ id, view = 'piano-roll', exportScore }: { id: string; view?: ToolMidiView;
  exportScore?(request: ToolScoreExportRequest, signal: AbortSignal): Promise<void> }) {
  const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;
  const comparison = document.createElement('div'); comparison.id = `${id}-comparison`; comparison.className = 'midi-preview-switch'; comparison.setAttribute('role', 'group');
  let state: InteractiveToolState | undefined, side: 'original' | 'result' = 'result';
  const selectedParts: Record<'original' | 'result', string> = { original: '', result: '' };
  let previewKey: string | undefined;
  let renderedContent: string | undefined;
  const originalButton = document.createElement('button'), resultButton = document.createElement('button');
  for (const [button, value] of [[originalButton, 'original'], [resultButton, 'result']] as const) {
    button.id = `${id}-${value}`; button.type = 'button'; button.className = 'secondary';
    button.addEventListener('click', () => { side = value; render(); }); comparison.append(button);
  }
  const partPicker = document.createElement('select'); partPicker.className = 'midi-preview-part';
  partPicker.hidden = true;
  partPicker.addEventListener('change', () => { selectedParts[visibleSide()] = partPicker.value; render(); });
  function visibleSide(): 'original' | 'result' { return !state?.result || side === 'original' && state.result.input ? 'original' : 'result'; }
  const label = () => t(side === 'original' || !state?.result ? 'Original MIDI' : 'MIDI preview');
  const preview = createMidiPreview({ id, label, view, onViewChange() { render(); },
    async exportScore(options, signal) {
      if (!state) return;
      const activeSide = visibleSide();
      const request: ToolScoreExportRequest = { ...options, side: activeSide, toolId: state.tool.id,
        inputId: state.input?.ref.id ?? null, resultId: state.result?.resultId ?? null,
        partIndex: selectedParts[activeSide] ? Number(selectedParts[activeSide]) : 0 };
      if (exportScore) await exportScore(request, signal);
      else await exportToolScore(() => state!, request, signal);
    },
  });
  const element = preview.element; element.classList.add('tool-midi-preview'); element.hidden = true;
  preview.controls.prepend(comparison, partPicker);
  function render() {
    if (!state) return;
    const result = state.result;
    const original = result ? result.input : state.input?.midi;
    const midi = side === 'original' && original ? original : result?.output ?? original;
    comparison.hidden = !original || !result;
    comparison.setAttribute('aria-label', t('MIDI preview'));
    originalButton.textContent = t('Original MIDI'); resultButton.textContent = t('Result');
    originalButton.setAttribute('aria-pressed', String(side === 'original'));
    resultButton.setAttribute('aria-pressed', String(side === 'result'));
    element.hidden = !midi;
    if (!midi) { previewKey = undefined; renderedContent = undefined; return; }
    const activeSide = visibleSide();
    let selectedPart = selectedParts[activeSide];
    if (selectedPart && !midi.tracks[Number(selectedPart)]) selectedPart = '';
    if (isScoreView(preview.view) && midi.tracks.length > 1 && !selectedPart) selectedPart = '0';
    selectedParts[activeSide] = selectedPart;
    partPicker.hidden = midi.tracks.length <= 1;
    partPicker.setAttribute('aria-label', t('Preview part')); partPicker.title = t('Preview part');
    const all = document.createElement('option'); all.value = ''; all.textContent = t('All source parts'); all.disabled = isScoreView(preview.view);
    partPicker.replaceChildren(all, ...midi.tracks.map((track, index) => {
      const option = document.createElement('option'); option.value = String(index);
      option.textContent = `${track.name || `${t('Track')} ${index + 1}`} · ${t('Channel')} ${track.channel}`;
      return option;
    }));
    partPicker.value = selectedPart;
    const contentKey = JSON.stringify([state.tool.id, state.input?.ref.id, result?.resultId]);
    const key = JSON.stringify([contentKey, side, selectedPart, preview.view, state.locale]);
    if (key === previewKey) return;
    let low = 127, high = 0;
    for (const source of [original, result?.output]) {
      for (const track of source?.tracks ?? []) {
        for (const note of track.notes) { low = Math.min(low, note.pitch); high = Math.max(high, note.pitch); }
      }
    }
    const midiFile = result ? result.midiFile : state.input?.midiFile;
    const selectedTrack = selectedPart ? Number(selectedPart) : midi.tracks.length === 1 ? 0 : undefined;
    const renderedKey = JSON.stringify([contentKey, selectedPart]);
    preview.update({ notes: (selectedTrack === undefined ? midi.tracks : [midi.tracks[selectedTrack]!]).flatMap(track => track.notes),
      durationBeats: Math.max(original?.durationBeats ?? 0, result?.output.durationBeats ?? 0),
      ...(selectedTrack === undefined ? {} : { sourceTrackIndex: selectedTrack }),
      ...(midiFile ? { notationTiming: { ticksPerQuarterNote: midiFile.ticksPerQuarterNote,
        timeSignatures: midiFile.globalEvents.flatMap(event => event.type === 'time_signature'
          ? [{ tick: event.tick, sourceTrackIndex: 0, numerator: event.numerator, denominatorPower: event.denominatorPower }] : []) } } : {}),
      ...(low <= high ? { pitchRange: { low, high } } : {}),
    }, renderedContent !== renderedKey);
    previewKey = key; renderedContent = renderedKey;
  }
  return {
    element,
    dispose: preview.dispose,
    update(next: InteractiveToolState) {
      if (state && (state.tool.id !== next.tool.id || state.input?.ref.id !== next.input?.ref.id)) {
        side = 'result'; previewKey = undefined; renderedContent = undefined;
        selectedParts.original = selectedParts.result = '';
      }
      state = next; render();
    },
  };
}
