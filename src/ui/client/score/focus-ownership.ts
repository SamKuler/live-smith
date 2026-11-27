export type ScoreFocusTarget = HTMLElement | SVGElement;

export function isScoreFocusTarget(element: Element | null): element is ScoreFocusTarget {
  return element instanceof HTMLElement || element instanceof SVGElement;
}

/** Preserve a requested focus handoff while the initiating element still owns keyboard focus. */
export function watchScoreFocus(ignoreMove?: () => boolean) {
  let held = document.hasFocus();
  let departing: Node | undefined;
  const entered = () => { if (!ignoreMove?.()) held = false; };
  const left = (event: FocusEvent) => {
    const target = event.target;
    if (ignoreMove?.() || !(target instanceof Node)) return;
    departing = target;
    // Layout can dispatch focusout before replacing the engraved element in the same turn.
    queueMicrotask(() => {
      if (target.isConnected) held = false;
      if (departing === target) departing = undefined;
    });
  };
  const blurred = () => { held = false; };
  document.addEventListener('focusin', entered);
  document.addEventListener('focusout', left);
  window.addEventListener('blur', blurred);
  return {
    isHeld: () => held && document.hasFocus() && !departing?.isConnected,
    dispose() {
      document.removeEventListener('focusin', entered);
      document.removeEventListener('focusout', left);
      window.removeEventListener('blur', blurred);
    },
  };
}
