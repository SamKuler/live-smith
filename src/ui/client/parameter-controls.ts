import type { createLocaleBindings, LocalizedText } from "./locale-bindings.js";

export function createParameterInclude(
  bindings: ReturnType<typeof createLocaleBindings>, title: LocalizedText,
  draft: { included: boolean }, render: (included: boolean) => void,
): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "parameter-include";
  const include = document.createElement("input");
  include.type = "checkbox";
  include.checked = draft.included;
  const caption = document.createElement("span");
  if (typeof title === "string") caption.setAttribute("translate", "no");
  bindings.text(caption, title);
  bindings.attribute(include, "aria-label", () => {
    const name = typeof title === "function" ? title() : title;
    return window.LiveSmithI18n ? window.LiveSmithI18n.t("Include {name}", { name }) : `Include ${name}`;
  });
  include.addEventListener("change", () => {
    draft.included = include.checked;
    render(draft.included);
  });
  label.append(include, caption);
  render(draft.included);
  return label;
}

export function createParameterSwitch(control: HTMLInputElement, caption?: HTMLLabelElement): HTMLLabelElement {
  const label = caption ?? document.createElement("label");
  label.className = caption ? "settings-switch" : "settings-switch parameter-value-switch";
  const track = document.createElement("span");
  track.className = "settings-switch-track";
  track.setAttribute("aria-hidden", "true");
  control.setAttribute("role", "switch");
  label.append(control, track);
  return label;
}

window.LiveSmithFactories ??= {};
window.LiveSmithFactories.createParameterInclude = createParameterInclude;
window.LiveSmithFactories.createParameterSwitch = createParameterSwitch;
