import { isSavedChatDraft, sameChatDraft, type ChatDraft, type SavedChatDraft } from "../model/chat-draft.js";
import { isMissingFileError } from "./errors.js";
import { createStorageId, requireSafeStorageId } from "./id.js";
import { withStorageTransaction } from "./persistence.js";
import { listSessionsInTransaction, persistTransientSessionInTransaction } from "./sessions.js";
import { listStoredChildren, readStoredText, removeStoredEntry, storedTreeExists, writeStoredJson } from "./sqlite.js";

export const CHAT_DRAFT_ROOT = "live-smith-chat-drafts";

function key(sessionId: string) {
  return `${CHAT_DRAFT_ROOT}/${requireSafeStorageId(sessionId, "Session ID")}/draft.json`;
}

export async function hasSessionChatDraft(directory: string | undefined, sessionId: string) {
  return directory !== undefined && storedTreeExists(directory, key(sessionId));
}

export async function listSessionChatDraftDirectoryIds(directory: string | undefined): Promise<string[]> {
  return directory ? listStoredChildren(directory, CHAT_DRAFT_ROOT) : [];
}

export async function deleteSessionChatDraft(directory: string | undefined, sessionId: string): Promise<void> {
  if (directory) await removeStoredEntry(directory, key(sessionId));
}

export async function readChatDraft(directory: string, sessionId: string): Promise<SavedChatDraft | null> {
  let text: string;
  try { text = await readStoredText(directory, key(sessionId)); }
  catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  const value: unknown = JSON.parse(text);
  if (!isSavedChatDraft(value)) throw new Error("Invalid chat draft.");
  return value;
}

export async function saveChatDraft(directory: string, projectKey: string, sessionId: string,
  expectedRevision: string | null, draft: ChatDraft) {
  return withStorageTransaction(directory, async transaction => {
    const sessions = await listSessionsInTransaction(transaction, directory, projectKey);
    if (!sessions.some(session => session.id === sessionId && !session.archivedAt)) return false;
    const current = await readChatDraft(directory, sessionId);
    // A reload can repeat the departing page's last write before it receives the receipt.
    if (sameChatDraft(current, draft)) return current?.revision ?? null;
    if ((current?.revision ?? null) !== expectedRevision) return false;
    if (!draft.prompt && !draft.brief) {
      await deleteSessionChatDraft(directory, sessionId);
      return null;
    }
    await persistTransientSessionInTransaction(transaction, directory, sessionId);
    const revision = createStorageId("draft");
    await writeStoredJson(directory, key(sessionId), { ...draft, revision });
    return revision;
  });
}
