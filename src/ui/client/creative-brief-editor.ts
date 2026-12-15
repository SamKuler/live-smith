import type { ChatDrafts } from "./chat-drafts.js";
import { isCreativeBrief, isCreativeBriefProposal, MAX_CREATIVE_BRIEF_CODE_POINTS, type CreativeBriefProposal } from "../../agent/creative-brief.js";
import type { ChatBridgeState } from "../chat-state.js";
import { uiMessage, type UiMessage } from "../../i18n/ui-message.js";
import { revealDisclosure } from "./disclosure-motion.js";

interface Dependencies {
  chatDrafts: ChatDrafts;
  getState(): ChatBridgeState;
  isBusy(): boolean;
  isDraftEditLocked(): boolean;
  confirmAction(input: { title: UiMessage; message: UiMessage; acceptLabel: UiMessage }): Promise<boolean>;
  runCommand(kind: string, input: { sessionId: string; creativeBrief: string; expectedCreativeBrief: string }, options: { cancellable: boolean }): Promise<boolean>;
}

export function createCreativeBriefEditor(deps: Dependencies) {
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values) ?? text;
  const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const set = <T extends HTMLElement, K extends keyof T>(node: T, property: K, value: T[K]) => {
    if (node[property] !== value) node[property] = value;
  };
  let input: HTMLTextAreaElement;
  let save: HTMLButtonElement;
  let rebase: HTMLButtonElement;
  let useProposal: HTMLButtonElement;
  let pendingSessionId: string | undefined;
  let proposal: CreativeBriefProposal | undefined;
  let renderedSessionId: string | undefined;

  function current() {
    const state = deps.getState();
    const session = state.sessions.find((entry) => entry.id === state.activeSessionId);
    const saved = session?.creativeBrief ?? "";
    const draft = deps.chatDrafts.open(state).brief;
    if (draft && draft.value !== draft.base && draft.value !== saved) return { session, draft, saved };
    if (draft) deps.chatDrafts.setBrief(state.activeSessionId, undefined);
    return { session, draft: { value: saved, base: saved }, saved };
  }

  function render() {
    const state = deps.getState();
    const { session, draft, saved } = current();
    const dirty = draft.value !== saved;
    const conflict = dirty && draft.base !== saved;
    const locked = deps.isDraftEditLocked() || pendingSessionId !== undefined || !session;
    const busy = locked || deps.isBusy();
    set(input, "value", draft.value);
    set(input, "disabled", locked);
    set(save, "disabled", busy || !dirty || conflict || !isCreativeBrief(draft.value));
    set(rebase, "disabled", locked);
    set(rebase, "hidden", !conflict);
    const conflictPanel = element("creativeBriefConflict");
    set(conflictPanel, "hidden", !conflict);
    set(element("creativeBriefSavedText"), "textContent", saved || t("Empty brief"));
    set(element("creativeBriefCount"), "textContent", t("{count} / {limit} characters", {
      count: String([...draft.value].length), limit: String(MAX_CREATIVE_BRIEF_CODE_POINTS),
    }));
    set(element("creativeBriefStatus"), "textContent", pendingSessionId === state.activeSessionId
      ? t("Saving…") : conflict ? t("The saved brief changed. Review it before saving your draft.")
        : !isCreativeBrief(draft.value) ? t("Creative brief is too long.")
          : dirty ? t("Unsaved changes") : saved ? t("Saved for this Session") : "");
    const previousProposal = proposal?.creativeBrief;
    proposal = undefined;
    const event = state.latestBriefProposal !== undefined ? state.latestBriefProposal : state.events.findLast((entry) => entry.kind === "tool_result" && entry.name === "propose_creative_brief");
    if (event) {
      try {
        const value: unknown = JSON.parse(event.content);
        if (isCreativeBriefProposal(value) && value.creativeBrief !== saved) proposal = value;
      } catch { /* Invalid historical tool output cannot become an editable proposal. */ }
    }
    set(element("creativeBriefProposal"), "hidden", !proposal);
    set(element("creativeBriefProposalText"), "textContent", proposal?.creativeBrief || t("Empty brief"));
    set(useProposal, "disabled", locked || !proposal);
    const disclosure = element<HTMLDetailsElement>("creativeBriefDisclosure");
    if (renderedSessionId !== state.activeSessionId) {
      disclosure.open = Boolean(saved || draft.value || proposal);
      renderedSessionId = state.activeSessionId;
    } else if (proposal && proposal.creativeBrief !== previousProposal) {
      revealDisclosure(disclosure);
      disclosure.open = true;
    }
    const buttonState = proposal ? "suggestion" : dirty ? "draft" : saved ? "saved" : "empty";
    const button = element<HTMLButtonElement>("briefShortcut");
    set(button, "textContent", t("Brief"));
    set(button, "title", proposal ? t("Brief suggestion") : dirty ? t("Brief · draft") : saved ? t("Brief · saved") : t("Creative brief"));
    if (button.dataset.state !== buttonState) button.dataset.state = buttonState;
    if (button.getAttribute("aria-label") !== t("Creative brief")) button.setAttribute("aria-label", t("Creative brief"));
  }

  function initialize() {
    input = element<HTMLTextAreaElement>("creativeBrief");
    input.maxLength = MAX_CREATIVE_BRIEF_CODE_POINTS * 2;
    save = element<HTMLButtonElement>("saveCreativeBriefButton");
    rebase = element<HTMLButtonElement>("rebaseCreativeBriefButton");
    useProposal = element<HTMLButtonElement>("useCreativeBriefProposalButton");
    input.addEventListener("input", () => {
      const { draft, saved } = current();
      const value = input.value;
      deps.chatDrafts.setBrief(deps.getState().activeSessionId,
        value === saved || value === draft.base ? undefined : { base: draft.base, value });
      render();
    });
    rebase.addEventListener("click", () => {
      const { draft, saved } = current();
      deps.chatDrafts.setBrief(deps.getState().activeSessionId, { base: saved, value: draft.value });
      render();
    });
    useProposal.addEventListener("click", async () => {
      if (!proposal || useProposal.disabled) return;
      const sessionId = deps.getState().activeSessionId;
      const choice = proposal;
      const { draft, saved } = current();
      const value = draft.value, base = draft.base;
      if (value !== saved && !await deps.confirmAction({
        title: uiMessage("Replace this draft with the suggestion?"),
        message: uiMessage("Your unsaved changes will be replaced. The saved brief stays unchanged until you save."),
        acceptLabel: uiMessage("Use suggestion"),
      })) return;
      if (deps.getState().activeSessionId !== sessionId || useProposal.disabled ||
          proposal?.creativeBrief !== choice.creativeBrief || proposal.expectedCreativeBrief !== choice.expectedCreativeBrief) return;
      const latest = current();
      if (latest.saved !== saved || latest.draft.value !== value || latest.draft.base !== base) return;
      deps.chatDrafts.setBrief(sessionId, { value: choice.creativeBrief, base: choice.expectedCreativeBrief });
      render();
      input.focus();
    });
    save.addEventListener("click", async () => {
      if (save.disabled) return;
      const { session, draft } = current();
      if (!session) return;
      pendingSessionId = session.id;
      render();
      try {
        await deps.runCommand("set_session_creative_brief", {
          sessionId: session.id, creativeBrief: draft.value, expectedCreativeBrief: draft.base,
        }, { cancellable: true });
      } finally {
        pendingSessionId = undefined;
        render();
      }
    });
  }
  return { initialize, render,
    open() {
      const disclosure = element<HTMLDetailsElement>("creativeBriefDisclosure");
      revealDisclosure(disclosure);
      disclosure.open = true;
      input.focus({ preventScroll: true });
    },
  };
}
