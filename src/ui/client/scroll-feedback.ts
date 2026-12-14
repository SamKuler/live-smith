/** Each scrollable surface owns its thumb, including panels in standalone editors. */
export function installScrollFeedback() {
  const timers = new WeakMap<HTMLElement, number>();
  const idleDelayMs = 650;

  function hide(element: HTMLElement) {
    window.clearTimeout(timers.get(element));
    timers.delete(element);
    element.classList.remove('is-scrolling');
  }

  document.addEventListener('scroll', event => {
    const element = event.target;
    if (!(element instanceof HTMLElement)) return;
    element.classList.add('is-scrolling');
    if (typeof element.onscrollend !== 'undefined') return;
    window.clearTimeout(timers.get(element));
    timers.set(element, window.setTimeout(() => hide(element), idleDelayMs));
  }, { capture: true, passive: true });

  document.addEventListener('scrollend', event => {
    if (event.target instanceof HTMLElement) hide(event.target);
  }, { capture: true, passive: true });
}
