import { isArtifactRef } from "../../agent/artifact-contracts.js";
import { isSafeStorageId } from "../../storage/id.js";
import type { MaterialArtifactRef, MaterialKind } from "../../storage/material-library.js";
import { MAX_SEARCH_QUERY_LENGTH } from "./search-contracts.js";

export type MaterialLibraryRequest = { sessionId: string } & (
  | { action: "list"; offset: number; query?: string; kind?: MaterialKind }
  | { action: "inspect" | "passage-preview" | "use" | "remove"; id: string }
  | { action: "favorite" | "status"; artifact: MaterialArtifactRef }
);

export function isMaterialLibraryRequest(value: unknown): value is MaterialLibraryRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  if (!isSafeStorageId(input.sessionId)) return false;
  if (input.action === "list") {
    return Object.keys(input).every(key => ["sessionId", "action", "offset", "query", "kind"].includes(key)) &&
      Number.isSafeInteger(input.offset) && Number(input.offset) >= 0 &&
      (input.query === undefined || typeof input.query === "string" && input.query.length <= MAX_SEARCH_QUERY_LENGTH) &&
      (input.kind === undefined || input.kind === "midi" || input.kind === "audio" || input.kind === "tool" || input.kind === "score" || input.kind === "passage");
  }
  if (input.action === "favorite" || input.action === "status") {
    return Object.keys(input).length === 3 && isArtifactRef(input.artifact) && input.artifact.kind !== "device-parameters";
  }
  return (input.action === "inspect" || input.action === "passage-preview" || input.action === "use" || input.action === "remove") &&
    Object.keys(input).length === 3 && isSafeStorageId(input.id);
}
