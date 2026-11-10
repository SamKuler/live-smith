import { artifactKey, pendingArtifactParentFromEvents, type ArtifactHistoryEvent, type ArtifactRef } from "../../agent/artifact-contracts.js";
import { isSessionArtifactDetail } from "./wire-contracts/artifacts.js";

interface Dependencies {
  getState(): {
    activeSessionId?: string;
    pendingArtifactSource?: ArtifactRef | null;
    events?: ArtifactHistoryEvent[];
    deletedArtifacts?: ArtifactRef[];
  };
  readArtifact(input: { sessionId: string; artifact: ArtifactRef }, signal: AbortSignal): Promise<unknown>;
  clear(sessionId: string): Promise<boolean>;
}

export function createComposerArtifactSource({ getState, readArtifact, clear }: Dependencies) {
  const chip = document.getElementById("composerArtifactSource")!;
  const label = chip.querySelector<HTMLElement>(".composer-artifact-source-label")!;
  const remove = chip.querySelector<HTMLButtonElement>("button")!;
  const prompt = document.getElementById("prompt") as HTMLTextAreaElement;
  const t = (message: string, params?: Record<string, string>) => window.LiveSmithI18n?.t(message, params) ?? message;
  let displayed: { sessionId: string; key: string; label?: string } | undefined;
  let reading: AbortController | undefined;
  let suspended = false;
  let busy = false;

  function syncBusy() {
    if (!chip.hidden && remove.disabled !== busy) remove.disabled = busy;
  }

  function renderLabel() {
    const name = displayed?.label;
    const text = name ? t("Based on {name}", { name }) : t("Based on a saved version");
    if (label.textContent !== text) {
      label.textContent = text;
      label.title = text;
    }
  }

  async function load(source: NonNullable<typeof displayed>, artifact: ArtifactRef) {
    const controller = new window.AbortController();
    reading = controller;
    try {
      const result = await readArtifact({ sessionId: source.sessionId, artifact }, controller.signal);
      if (reading !== controller || !isSessionArtifactDetail(result) || result.sessionId !== source.sessionId ||
          artifactKey(result.artifact.ref) !== source.key) return;
      const { label, version } = result.artifact;
      source.label = version ? `${label} · v${version.number}` : label;
      renderLabel();
    } catch {
      // A missing label still leaves the saved selection available to remove.
    } finally {
      if (reading === controller) reading = undefined;
    }
  }

  function render() {
    if (suspended) return;
    const state = getState();
    const artifact = state.pendingArtifactSource === undefined
      ? pendingArtifactParentFromEvents(state.events ?? [])
      : state.pendingArtifactSource;
    const sessionId = state.activeSessionId;
    if (!sessionId || !artifact || state.deletedArtifacts?.some((ref) => ref.kind === artifact.kind && ref.id === artifact.id)) {
      reading?.abort(); reading = undefined;
      displayed = undefined;
      if (!chip.hidden) chip.hidden = true;
      return;
    }
    const key = artifactKey(artifact);
    if (displayed?.sessionId !== sessionId || displayed.key !== key) {
      reading?.abort();
      displayed = { sessionId, key };
      void load(displayed, artifact);
    }
    if (chip.hidden) chip.hidden = false;
    renderLabel();
    syncBusy();
  }

  remove.addEventListener("click", async () => {
    const source = displayed;
    if (!source || remove.disabled) return;
    const hadFocus = document.activeElement === remove;
    const completed = await clear(source.sessionId);
    if (!hadFocus || getState().activeSessionId !== source.sessionId || prompt.closest("[hidden], [inert]") ||
        (document.activeElement !== remove && document.activeElement !== document.body)) return;
    if (completed && chip.hidden && !prompt.disabled) prompt.focus({ preventScroll: true });
    else if (displayed === source && !remove.disabled) remove.focus({ preventScroll: true });
  });
  window.addEventListener("pagehide", () => {
    suspended = true;
    if (reading) { reading.abort(); reading = undefined; displayed = undefined; }
  });
  window.addEventListener("pageshow", () => { suspended = false; render(); });

  return {
    render,
    setBusy(value: boolean) { busy = value; syncBusy(); },
  };
}
