import type { MaterialArtifactRef, MaterialSummary, MaterialPage } from "../../storage/material-library.js";
import type { SessionArtifact } from "./session-artifacts.js";

export interface LibraryDetail {
  entry: MaterialSummary;
  midi?: NonNullable<SessionArtifact["midi"]>;
  presets?: { name: string }[];
  score?: NonNullable<SessionArtifact['score']> & { document: NonNullable<NonNullable<SessionArtifact['score']>['document']> };
}

export type MaterialLibraryResponse =
  | { sessionId: string; page: MaterialPage }
  | { sessionId: string; detail: LibraryDetail }
  | { sessionId: string; id: string; passagePreview: import("../../score/passage-preview.js").PassagePreviewContent }
  | { sessionId: string; favoriteId?: string }
  | { sessionId: string; removed: boolean }
  | { sessionId: string; artifact: MaterialArtifactRef };
