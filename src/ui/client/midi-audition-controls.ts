import type { MidiAudition } from './midi-audition.js';

export function createMidiAuditionControls(input: { audition: MidiAudition; t(text: string): string; position(beat: number | undefined): void }) {
  const root = document.createElement('div'); root.className = 'midi-audition-controls';
  const button = (id: string, path: string) => {
    const value = document.createElement('button'); value.type = 'button'; value.className = 'icon-button'; value.id = id;
    value.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
    root.append(value); return value;
  };
  const play = button('auditionPlay', 'M5 3 12 8 5 13Z');
  const stop = button('auditionStop', 'M4 4H12V12H4Z');
  const loop = button('auditionLoop', 'M12 3 14 5 12 7M14 5H4A2 2 0 0 0 2 7M4 13 2 11 4 9M2 11H12A2 2 0 0 0 14 9');
  const speed = document.createElement('select'); speed.id = 'auditionSpeed';
  for (const multiplier of [.5, .75, 1, 1.25, 1.5, 2]) {
    const option = document.createElement('option'); option.value = String(multiplier); option.textContent = `${multiplier}×`; speed.append(option);
  }
  const volume = document.createElement('input'); volume.id = 'auditionVolume'; volume.type = 'range'; volume.min = '0'; volume.max = '1'; volume.step = '.01';
  const time = document.createElement('output'); time.className = 'midi-audition-time';
  root.append(speed, volume, time);
  let animation: number | undefined;
  const label = (element: HTMLElement, text: string) => { element.title = input.t(text); element.setAttribute('aria-label', input.t(text)); };
  const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
  function position() {
    const state = input.audition.snapshot();
    time.value = `${clock(state.positionSeconds / state.speed)} / ${clock(state.durationSeconds / state.speed)}`;
    input.position(['playing', 'paused', 'ended'].includes(state.status) ? state.beat : undefined);
  }
  function animate() { position(); animation = window.requestAnimationFrame(animate); }
  function render() {
    const state = input.audition.snapshot();
    const active = state.status === 'playing' || state.status === 'starting';
    const available = Boolean(state.result?.output.tracks.some(track => track.notes.some(note => note.velocity > 0)));
    play.disabled = !available;
    play.querySelector('path')!.setAttribute('d', active ? 'M5 3V13M11 3V13' : 'M5 3 12 8 5 13Z');
    label(play, active ? 'Pause MIDI audition' : 'Play MIDI audition');
    play.setAttribute('aria-busy', String(state.status === 'starting'));
    stop.disabled = !available || state.status === 'stopped'; label(stop, 'Stop MIDI audition');
    loop.disabled = !available; label(loop, 'Loop MIDI audition'); loop.setAttribute('aria-pressed', String(state.loop));
    label(speed, 'Audition speed'); speed.value = String(state.speed);
    label(volume, 'Audition volume'); volume.value = String(state.volume); volume.setAttribute('aria-valuetext', `${Math.round(state.volume * 100)}%`);
    root.title = input.t('Basic synthesized sounds'); label(time, 'Audition position');
    if (animation !== undefined) { window.cancelAnimationFrame(animation); animation = undefined; }
    position();
    if (state.status === 'playing') animation = window.requestAnimationFrame(animate);
  }
  play.addEventListener('click', () => {
    if (['playing', 'starting'].includes(input.audition.snapshot().status)) input.audition.pause();
    else void input.audition.play();
  });
  stop.addEventListener('click', () => input.audition.stop());
  loop.addEventListener('click', () => input.audition.setLoop(!input.audition.snapshot().loop));
  speed.addEventListener('change', () => input.audition.setSpeed(Number(speed.value)));
  volume.addEventListener('input', () => input.audition.setVolume(Number(volume.value)));
  return { element: root, render };
}
