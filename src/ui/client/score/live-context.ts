import type { ScoreLiveView, ScoreLiveSourceContext } from '../../score-state.js';

const t = (text: string) => window.LiveSmithI18n?.t(text) ?? text;

export function liveClipStatus(available: boolean, status: ScoreLiveView['status']) {
  if (!available) return 'Offline';
  return status === 'synced' ? 'Synced to Live' : 'Available';
}

/** Detached source observations accompany the score's existing project controls. */
export function createScoreLiveContext(onMeter: (sourceId: string | undefined) => void) {
  const element = document.createElement('section'); element.className = 'score-live-context'; element.hidden = true;
  let current: ScoreLiveView | undefined, key = '', disabled = false;
  function render() {
    const sources = current?.sources?.length ? current.sources : current?.source ? [{ ...current.source, sourceId: undefined }] : [];
    element.hidden = !sources.length && current?.setTempo === undefined;
    const next = JSON.stringify([document.documentElement.lang, current?.setTempo, current?.status === 'synced', sources]);
    if (key !== next) {
      key = next; element.replaceChildren();
      if (current?.setTempo !== undefined) {
        const tempo = document.createElement('p'); tempo.className = 'score-live-tempo';
        tempo.textContent = `${t('Live tempo')} · ${new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 3 }).format(current.setTempo)} BPM`;
        element.append(tempo);
      }
      for (const source of sources) {
        const row = document.createElement('div'); row.className = 'score-live-source';
        const title = document.createElement('h3'); title.textContent = `${source.trackName} · ${source.clipName}`;
        const values = document.createElement('dl'), format = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 4 });
        const range = (start: number, end: number) => `${format.format(start)}–${format.format(end)}`;
        function detail(label: string, value: string) { const term = document.createElement('dt'), text = document.createElement('dd'); term.textContent = t(label); text.textContent = value; values.append(term, text); }
        if ('available' in source) detail('Clip status', t(liveClipStatus(source.available, current!.status)));
        const location = source.location;
        if (location) detail('Live location', location.kind === 'session' ? `${t('Scene')} ${location.slotIndex + 1}`
          : location.kind === 'take-lane' ? `${t('Take Lane')} · ${location.laneName}` : t('Arrangement'));
        const context: ScoreLiveSourceContext | undefined = source.context;
        if (context) {
          if (location?.kind !== 'session') detail('Arrangement beats', range(context.startTime, context.endTime));
          detail('Source beats', range(context.startMarker, context.endMarker));
          if (context.looping) detail('Loop beats', range(context.loopStart, context.loopEnd));
          if (context.sceneMeter) detail('Scene time signature', `${context.sceneMeter.beats}/${context.sceneMeter.beatType}`);
          if (context.sceneTempo !== undefined) detail('Scene tempo', `${format.format(context.sceneTempo)} BPM`);
          if (context.scale?.enabled) {
            const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
            detail('Live scale', `${names[context.scale.rootNote]} · ${context.scale.name}`);
          }
        }
        row.append(title, values);
        if (!('canRefresh' in source) || source.canRefresh !== false) {
          const meter = document.createElement('button'); meter.type = 'button'; meter.className = 'secondary'; meter.dataset.sourceMeter = source.sourceId ?? '';
          meter.textContent = t('Source time signature…'); meter.addEventListener('click', () => onMeter(source.sourceId)); row.append(meter);
        }
        element.append(row);
      }
    }
    for (const button of element.querySelectorAll<HTMLButtonElement>('button')) button.disabled = disabled;
  }
  return { element, update(live: ScoreLiveView | undefined, busy: boolean) { current = live; disabled = busy; render(); }, translate() { key = ''; render(); } };
}
