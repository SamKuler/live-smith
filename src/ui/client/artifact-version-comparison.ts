import type { SessionArtifact } from "../../app/session/session-artifacts.js";
import { createLocaleBindings, type LocalizedText } from "./locale-bindings.js";

export interface ArtifactComparisonInput {
  sessionId: string;
  artifact: SessionArtifact;
  isCurrent(): boolean;
}
interface Pair { sessionId: string; artifactRef: string; baseArtifactRef: string }
type ReadRequest = Pair & { offset?: number };

export function createArtifactVersionComparison<T extends Pair>(input: ArtifactComparisonInput & {
  read(request: ReadRequest, signal: AbortSignal): Promise<unknown>;
  isResult(value: unknown): value is T;
  render(result: T, request: ReadRequest): void;
  onToggle?(open: boolean): void;
  clearOnClose?: boolean;
  onCancel?(): void;
  refreshLocale?(): void;
}) {
  const bindings = createLocaleBindings();
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values) ?? text;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: LocalizedText) => {
    const element = document.createElement(tag); element.className = className;
    if (text !== undefined) bindings.text(element, text);
    return element;
  };
  const detail = node("details", "artifact-details artifact-diff");
  const summary = node("summary", "", () => t("Version comparison"));
  const baselineField = node("label", "artifact-version-field artifact-diff-baseline");
  baselineField.append(node("span", "", () => t("Compare against")));
  const baseline = node("select", "");
  baselineField.append(baseline);
  const status = node("p", "field-hint"); status.setAttribute("role", "status"); status.hidden = true;
  const retry = node("button", "secondary", () => t("Retry differences")); retry.type = "button"; retry.hidden = true;
  const content = node("div", "artifact-diff-content");
  detail.append(summary, baselineField, status, retry, content);
  let artifact = input.artifact;
  let controller: AbortController | undefined, loaded = false, pendingOffset: number | undefined;
  async function read() {
    if (controller || loaded || !detail.open || !input.isCurrent()) return;
    const baseArtifactRef = baseline.value;
    if (!baseArtifactRef || baseline.selectedOptions[0]?.disabled) return;
    const attempt = new window.AbortController(); controller = attempt;
    status.hidden = false; bindings.text(status, () => t("Reading version differences…")); retry.hidden = true;
    try {
      const request = { sessionId: input.sessionId, artifactRef: artifact.ref.id, baseArtifactRef,
        ...(pendingOffset === undefined ? {} : { offset: pendingOffset }) };
      const result = await input.read(request, attempt.signal);
      if (!input.isCurrent() || controller !== attempt || !detail.open) return;
      if (!input.isResult(result) || result.sessionId !== request.sessionId || result.artifactRef !== request.artifactRef ||
          result.baseArtifactRef !== baseArtifactRef) throw new Error("Version differences are unavailable.");
      input.render(result, request); loaded = true; status.hidden = true;
    } catch (error) {
      if (input.isCurrent() && controller === attempt) {
        bindings.text(status, () => error instanceof Error ? t(error.message) : t("Version differences are unavailable.")); retry.hidden = false;
      }
    } finally { if (controller === attempt) controller = undefined; }
  }
  function cancel() { controller?.abort(); controller = undefined; input.onCancel?.(); }
  function clear() {
    if (content.contains(document.activeElement)) summary.focus({ preventScroll: true });
    cancel(); loaded = false; pendingOffset = undefined; content.replaceChildren(); status.hidden = true; retry.hidden = true;
  }
  function reset() { clear(); void read(); }
  detail.addEventListener("toggle", () => {
    if (!detail.isConnected) return;
    input.onToggle?.(detail.open);
    if (detail.open) void read();
    else if (input.clearOnClose) clear();
    else cancel();
  });
  baseline.addEventListener("change", () => { update(artifact); reset(); });
  retry.addEventListener("click", () => { void read(); });
  function update(value: SessionArtifact) {
    if (bindings.refresh(detail)) input.refreshLocale?.();
    const parentId = value.version?.derivedFromId;
    const previous = baseline.selectedOptions[0];
    const selected = previous?.value || parentId;
    artifact = value;
    const alternatives = (value.versions ?? []).filter(version => version.id !== value.ref.id);
    const options = alternatives.map(version => ({ id: version.id, label: `v${version.number} · ${version.label}`,
      number: String(version.number), missing: false }));
    for (const id of new Set([parentId, selected])) {
      if (!id || options.some(option => option.id === id)) continue;
      const number = [...baseline.options].find(option => option.value === id)?.dataset.number ?? "";
      options.push({ id, number, missing: true, label: number
        ? t("v{version} · unavailable", { version: number }) : t("Source version unavailable") });
    }
    if (JSON.stringify([...baseline.options].map(option => [option.value, option.textContent, option.disabled])) !==
        JSON.stringify(options.map(option => [option.id, option.label, option.missing]))) {
      baseline.replaceChildren(...options.map(entry => {
        const option = node("option", "", entry.label); option.value = entry.id; option.dataset.number = entry.number;
        option.disabled = entry.missing; return option;
      }));
    }
    baseline.value = selected ?? options[0]?.id ?? "";
    baseline.disabled = !alternatives.length;
    if (previous && previous.disabled !== baseline.selectedOptions[0]?.disabled) reset();
  }
  update(artifact);
  return { element: detail, summary, content, t, node, bindings, update, reset,
    page(offset: number) { cancel(); pendingOffset = offset; loaded = false; void read(); },
    resume() { if (retry.hidden) void read(); },
    dispose: input.clearOnClose ? clear : cancel };
}
