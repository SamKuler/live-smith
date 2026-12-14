import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { isImeKeyboardEvent } from "./ime-keyboard.js";

type HelpControl = HTMLButtonElement | HTMLSelectElement;
interface InlineHelpSurface { refresh(): void; close(): void; contains(owner: Element, target: EventTarget | null): boolean }
let helpSurface: InlineHelpSurface | undefined;

/** One help surface serves both authored fields and dynamically rendered controls. */
export function createInlineHelp(): InlineHelpSurface {
  if (helpSurface) return helpSurface;
  const tip = document.createElement("div");
  tip.id = "inline-help-content"; tip.className = "inline-help-content";
  tip.setAttribute("role", "tooltip"); tip.hidden = true;
  let active: HelpControl | undefined;
  let pending: HelpControl | undefined;
  let pinned = false;
  let pointerInside = false;
  let pointerInput = false;
  let enterTimer: number | undefined;
  let leaveTimer: number | undefined;
  let stopPositioning: (() => void) | undefined;
  const controlAt = (target: EventTarget | null) => target instanceof Element
    ? target.closest<HelpControl>("button.inline-help[data-tooltip], :is(button, select).action-tooltip[data-tooltip]") ?? undefined : undefined;
  const observer = new MutationObserver(refresh);

  function cancelOpen() {
    window.clearTimeout(enterTimer);
    enterTimer = undefined; pending = undefined;
  }
  function close() {
    cancelOpen();
    window.clearTimeout(leaveTimer);
    stopPositioning?.(); stopPositioning = undefined; observer.disconnect();
    if (active) {
      if (active.classList.contains("inline-help")) active.setAttribute("aria-expanded", "false");
      const ids = (active.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(id => id && id !== tip.id);
      if (ids.length) active.setAttribute("aria-describedby", ids.join(" ")); else active.removeAttribute("aria-describedby");
    }
    active = undefined; pinned = pointerInside = false; tip.hidden = true;
    if (tip.parentElement instanceof HTMLDialogElement) tip.remove();
  }
  function position() {
    const button = active;
    if (!button) return;
    void computePosition(button, tip, {
      strategy: "fixed", placement: button.classList.contains("action-tooltip") ? "top" : "bottom-start",
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 }), size({ padding: 8,
        apply({ availableHeight, elements }) {
          if (active === button) elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
        } })],
    }).then(({ x, y }) => {
      if (active === button) Object.assign(tip.style, { left: `${x}px`, top: `${y}px` });
    });
  }
  function available(button: HelpControl) {
    if (!button.isConnected || button.disabled || button.closest("[hidden], [inert], dialog:not([open])") || !button.dataset.tooltip) return false;
    for (let parent = button.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement && !parent.open && !parent.querySelector(":scope > summary")?.contains(button)) {
        return false;
      }
    }
    return true;
  }
  function refresh() {
    if (!active) return;
    if (!available(active)) { close(); return; }
    if (tip.textContent !== active.dataset.tooltip) tip.textContent = active.dataset.tooltip!;
    position();
  }
  function open(button: HelpControl) {
    cancelOpen();
    window.clearTimeout(leaveTimer);
    if (active === button) return;
    close();
    if (!available(button)) return;
    // A modal dialog sits above the document and makes the rest of the page inert.
    (button.closest("dialog[open]") ?? document.body).append(tip);
    active = button; tip.textContent = button.dataset.tooltip!; tip.hidden = false;
    if (button.classList.contains("inline-help")) button.setAttribute("aria-expanded", "true");
    const ids = new Set((button.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean));
    ids.add(tip.id); button.setAttribute("aria-describedby", [...ids].join(" "));
    stopPositioning = autoUpdate(button, tip, position);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "data-tooltip", "inert", "open"] });
  }
  function leave() {
    window.clearTimeout(leaveTimer);
    leaveTimer = window.setTimeout(() => {
      if (!pinned && !pointerInside && document.activeElement !== active) close();
    }, 150);
  }
  function onPointerOver(event: Event) {
    const button = controlAt(event.target);
    const selecting = button instanceof HTMLSelectElement && document.activeElement === button;
    if (button && !selecting && button !== active && button !== pending && !pinned && document.activeElement !== active) {
      close();
      pending = button;
      enterTimer = window.setTimeout(() => {
        open(button);
        pointerInside = active === button;
      }, 600);
    }
    if ((button && button === active) || tip.contains(event.target as Node)) {
      pointerInside = true;
      window.clearTimeout(leaveTimer);
    }
  }
  function onPointerOut(event: PointerEvent) {
    const next = event.relatedTarget as Node | null;
    if (pending && !pending.contains(next)) cancelOpen();
    if (!active) return;
    if (next && (active.contains(next) || tip.contains(next))) return;
    pointerInside = false; leave();
  }
  function onFocusIn(event: FocusEvent) {
    const dialog = event.target instanceof Element && event.target.closest("dialog[open]");
    // Entering the dialog moves focus automatically. Show help on navigation within it.
    if (dialog && !dialog.contains(event.relatedTarget as Node | null)) { close(); return; }
    const control = controlAt(event.target);
    // Native selects may match :focus-visible after a pointer press.
    if (control && !pointerInput && (!(control instanceof HTMLSelectElement) || control.matches(":focus-visible"))) open(control);
  }
  function onFocusOut(event: FocusEvent) {
    if (active && event.target === active && !pointerInside && !tip.contains(event.relatedTarget as Node | null)) close();
    else leave();
  }
  function onClick(event: MouseEvent) {
    cancelOpen();
    const button = controlAt(event.target);
    if (!button) return;
    if (button.classList.contains("action-tooltip")) { if (active === button) close(); return; }
    if (active === button && pinned) close();
    else { open(button); pinned = true; }
  }
  function onOutside(event: PointerEvent) {
    pointerInput = true;
    cancelOpen();
    if (active instanceof HTMLSelectElement && active === controlAt(event.target)) { close(); return; }
    if (active && !active.contains(event.target as Node) && !tip.contains(event.target as Node)) close();
  }
  function onKey(event: KeyboardEvent) {
    if (isImeKeyboardEvent(event)) return;
    pointerInput = false;
    cancelOpen();
    if (active instanceof HTMLSelectElement && event.key !== "Escape") { close(); return; }
    if (event.key === "Escape" && active) {
      // A dialog may focus its close action on entry. Its label should not consume Escape.
      const dialogAction = tip.parentElement instanceof HTMLDialogElement && active.classList.contains("action-tooltip");
      close();
      if (!dialogAction) { event.preventDefault(); event.stopImmediatePropagation(); }
    }
  }
  document.addEventListener("pointerover", onPointerOver);
  document.addEventListener("pointerout", onPointerOut);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("click", onClick);
  document.addEventListener("pointerdown", onOutside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("pagehide", close);
  return helpSurface = {
    refresh,
    close,
    contains(owner: Element, target: EventTarget | null) {
      return Boolean(active && owner.contains(active) && target instanceof Node && tip.contains(target));
    },
  };
}
