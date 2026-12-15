import { isCreativeBrief, MAX_CREATIVE_BRIEF_CODE_POINTS } from "../agent/creative-brief.js";

export interface ChatDraft {
  prompt: string;
  brief?: { value: string; base: string };
}

export interface SavedChatDraft extends ChatDraft {
  revision: string;
}

export function sameChatDraft(left: ChatDraft | null, right: ChatDraft): boolean {
  return (left?.prompt ?? "") === right.prompt && left?.brief?.base === right.brief?.base &&
    left?.brief?.value === right.brief?.value;
}

export function isChatDraft(value: unknown): value is ChatDraft {
  if (!value || typeof value !== "object") return false;
  const { prompt, brief } = value as ChatDraft;
  return typeof prompt === "string" && Object.keys(value).every(key => key === "prompt" || key === "brief") &&
    (brief === undefined || Boolean(brief && typeof brief === "object" &&
      Object.keys(brief).every(key => key === "value" || key === "base") &&
      typeof brief.value === "string" && brief.value.length <= MAX_CREATIVE_BRIEF_CODE_POINTS * 2 && isCreativeBrief(brief.base)));
}

export function isSavedChatDraft(value: unknown): value is SavedChatDraft {
  if (!value || typeof value !== "object") return false;
  const { revision, ...draft } = value as SavedChatDraft;
  return typeof revision === "string" && revision.length > 0 && revision.length <= 128 && isChatDraft(draft);
}
