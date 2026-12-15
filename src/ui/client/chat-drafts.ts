import { isChatDraft, sameChatDraft, type ChatDraft, type SavedChatDraft } from "../../model/chat-draft.js";
import type { ChatBridgeState } from "../chat-state.js";

interface Entry {
  value: ChatDraft;
  revision: string | null | undefined;
  pending: boolean;
  conflict?: boolean;
  timer?: number;
  saving?: Promise<void>;
  unconfirmed?: ChatDraft;
}

type Write = { sessionId: string; revision: string | null; draft: ChatDraft };

export function createChatDrafts(
  save: (input: Write) => Promise<string | null | false>,
  read: (sessionId: string) => Promise<SavedChatDraft | null>,
  reportFailure: (conflict: boolean) => void,
) {
  const entries = new Map<string, Entry>();
  let leaving = false;
  const key = (id: string) => "live-smith:chat-draft:" + id;

  // A tab can reload before its debounced write reaches the host.
  function checkpoint(id: string, entry?: Entry) {
    try {
      if (!entry) return window.sessionStorage.removeItem(key(id));
      const { value, revision, unconfirmed } = entry;
      window.sessionStorage.setItem(key(id), JSON.stringify({
        value, revision, unconfirmed: unconfirmed === value ? undefined : unconfirmed,
      }));
    } catch { /* Some embedded views have no session storage. */ }
  }

  async function flush(id: string, entry: Entry): Promise<void> {
    window.clearTimeout(entry.timer);
    if (entry.saving) return entry.saving;
    if (entry.revision === undefined || !entry.pending || entry.conflict) return;
    entry.saving = (async () => {
      let failedWrite: ChatDraft | undefined;
      while (entry.pending && entries.get(id) === entry) {
        let value = entry.unconfirmed ?? entry.value;
        let revision: string | null | false;
        if (entry.unconfirmed) {
          // Verify a lost receipt before advancing the revision or writing newer edits.
          const saved = await read(id);
          if (entries.get(id) !== entry) return;
          delete entry.unconfirmed;
          revision = saved?.revision ?? null;
          if (sameChatDraft(saved, entry.value)) value = entry.value;
          else if (!sameChatDraft(saved, value)) {
            if (revision !== entry.revision) revision = false;
            else if (failedWrite !== entry.value) continue;
            else {
              if (!leaving) reportFailure(false);
              return;
            }
          }
        } else {
          entry.unconfirmed = value;
          try {
            revision = await save({ sessionId: id, revision: entry.revision!, draft: value });
          } catch {
            failedWrite = value;
            continue;
          }
          delete entry.unconfirmed;
        }
        if (entries.get(id) !== entry) return;
        if (revision === false) {
          // Keep the editor intact, but let an explicit reload fetch the other window's copy.
          entry.conflict = true;
          if (!leaving) {
            checkpoint(id);
            reportFailure(true);
          }
          return;
        }
        entry.revision = revision;
        entry.pending = !sameChatDraft(entry.value, value);
        if (!leaving) checkpoint(id, entry.pending ? entry : undefined);
      }
    })().catch(() => {
      if (!leaving && entries.get(id) === entry) reportFailure(false);
    }).finally(() => { delete entry.saving; });
    return entry.saving;
  }

  function change(id: string, value: ChatDraft) {
    const entry = entries.get(id);
    if (!entry) return;
    if (sameChatDraft(entry.value, value)) return;
    entry.value = value;
    if (entry.conflict) return;
    window.clearTimeout(entry.timer);
    if (!value.prompt && !value.brief && !entry.unconfirmed && entry.revision === null) {
      entry.pending = false;
      checkpoint(id);
      return;
    }
    queue(id, entry);
  }

  function queue(id: string, entry: Entry) {
    entry.pending = true;
    checkpoint(id, entry);
    if (entry.revision === undefined) return;
    if (entry.value.prompt || entry.value.brief) entry.timer = window.setTimeout(() => void flush(id, entry), 350);
    else void flush(id, entry);
  }

  function open(state: ChatBridgeState) {
    const id = state.activeSessionId;
    const existing = entries.get(id);
    if (existing) return existing.value;
    const saved = state.chatDraft;
    const value: ChatDraft = { prompt: saved?.prompt ?? "", ...(saved?.brief ? { brief: saved.brief } : {}) };
    const entry: Entry = { revision: saved === undefined ? undefined : saved?.revision ?? null, value, pending: false };
    entries.set(id, entry);
    try {
      const local = window.sessionStorage.getItem(key(id));
      if (local) {
        const pending = JSON.parse(local);
        if (isChatDraft(pending?.value)) {
          if (sameChatDraft(value, pending.value)) checkpoint(id);
          else {
            // The pending tab must never overwrite edits made in another window.
            const confirmed = isChatDraft(pending.unconfirmed) && sameChatDraft(value, pending.unconfirmed);
            if (!confirmed && (pending.revision === null || typeof pending.revision === "string")) {
              entry.revision = pending.revision;
            }
            entry.value = pending.value;
            queue(id, entry);
          }
        }
      }
    } catch { /* The host copy remains usable. */ }
    return entry.value;
  }

  function forget(id: string) {
    window.clearTimeout(entries.get(id)?.timer);
    entries.delete(id);
    checkpoint(id);
  }

  function flushAll() {
    const writes: Promise<void>[] = [];
    for (const [id, entry] of entries) {
      if (entry.pending && entry.revision !== undefined && !entry.conflict) writes.push(flush(id, entry));
    }
    return writes.length ? Promise.all(writes) : undefined;
  }
  window.addEventListener("pagehide", () => { leaving = true; void flushAll(); });
  window.addEventListener("pageshow", () => { leaving = false; });
  return {
    open, forget, flushAll,
    async flushSession(id: string) {
      const entry = entries.get(id);
      if (!entry?.pending || entry.revision === undefined) return true;
      if (entry.conflict) reportFailure(true);
      else await flush(id, entry);
      return !entry.pending;
    },
    hasBrief: (id: string) => Boolean(entries.get(id)?.value.brief),
    hasUnsavedChanges: () => [...entries.values()].some(entry => entry.pending && (entry.revision !== undefined || entry.value.brief)),
    saved: (id: string) => {
      const entry = entries.get(id);
      return entry?.revision !== undefined && !entry.pending;
    },
    setPrompt(id: string, prompt: string) {
      const value = entries.get(id)?.value;
      if (value) change(id, { ...value, prompt });
    },
    setBrief(id: string, brief?: ChatDraft["brief"]) {
      const value = entries.get(id)?.value;
      if (value) change(id, { prompt: value.prompt, ...(brief ? { brief: { ...brief } } : {}) });
    },
    discard() { for (const id of entries.keys()) forget(id); },
  };
}

export type ChatDrafts = ReturnType<typeof createChatDrafts>;
