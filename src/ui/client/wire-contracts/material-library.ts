import { isScorePassagePreview, isPassageNotationPreview } from "./passage-preview.js";
import { isArtifactLabel, isArtifactRef } from "../../../agent/artifact-contracts.js";
import type { LibraryDetail, MaterialLibraryResponse } from "../../../app/session/material-library-view.js";
import { MAX_SEARCH_QUERY_LENGTH, normalizeSearchQuery } from "../../../app/session/search-contracts.js";
import type { MaterialPage, MaterialSummary } from "../../../storage/material-library.js";
import { isArtifactAudioMetadata, isArtifactMidiPreview } from "./artifacts.js";
import { isScoreArtifactPreview, isScoreArtifactSummary } from "./score-artifacts.js";

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, minimum = 0): value is number => Number.isSafeInteger(value) && Number(value) >= minimum;
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const kind = (value: unknown) => value === "midi" || value === "audio" || value === "tool" || value === "score" || value === "passage";
const date = (value: unknown): value is string => text(value, 64) && Number.isFinite(Date.parse(value));
const storageId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value);
const libraryId = (value: unknown): value is string => storageId(value) && /^material_[a-f0-9]{64}_[A-Za-z0-9_-]+$/u.test(value);

function isSummary(value: unknown): value is MaterialSummary {
  if (!object(value) || !libraryId(value.id) || !isArtifactLabel(value.label) || !integer(value.version, 1) || !date(value.savedAt) ||
      !object(value.origin) || !storageId(value.origin.sessionId) || !storageId(value.origin.artifactId) ||
      !integer(value.origin.version, 1) || !date(value.origin.createdAt) || !text(value.origin.sourceLabel, 1024) ||
      (value.origin.audioJobId !== undefined && !storageId(value.origin.audioJobId)) ||
      (value.origin.toolRun !== undefined && (!object(value.origin.toolRun) ||
        !storageId(value.origin.toolRun.toolArtifactId) || !storageId(value.origin.toolRun.runId)))) return false;
  if (value.kind === "passage") return object(value.passage) && isArtifactLabel(value.passage.sourceName) && integer(value.passage.eventCount, 1) && value.passage.eventCount <= 4096 && integer(value.passage.laneCount, 1) && value.passage.laneCount <= 4096;
  if (value.kind === "audio") return isArtifactAudioMetadata(value.audio);
  if (value.kind === "score") return isScoreArtifactSummary(value.score);
  if (value.kind === "midi") return object(value.midi) && integer(value.midi.noteCount, 1) && value.midi.noteCount <= 4096 &&
    typeof value.midi.durationBeats === "number" && Number.isFinite(value.midi.durationBeats) && value.midi.durationBeats > 0;
  return value.kind === "tool" && object(value.tool) && text(value.tool.description, 4096) &&
    (value.tool.inputKind === "midi" || value.tool.inputKind === "none") && integer(value.tool.presetCount);
}

function isPage(value: unknown): value is MaterialPage {
  return object(value) && Array.isArray(value.entries) && value.entries.length <= 24 && integer(value.total) && integer(value.offset) &&
    (value.query === undefined || text(value.query, MAX_SEARCH_QUERY_LENGTH) && normalizeSearchQuery(value.query) === value.query) &&
    (value.kind === undefined || kind(value.kind)) &&
    value.entries.every(entry => isSummary(entry) && (value.kind === undefined || entry.kind === value.kind));
}

function isDetail(value: unknown): value is LibraryDetail {
  if (!object(value) || !isSummary(value.entry)) return false;
  if (value.entry.kind === "score") return isScoreArtifactPreview(value.score, true) &&
    value.score.documentRevision === value.entry.score.documentRevision && value.score.partCount === value.entry.score.partCount &&
    value.score.measureCount === value.entry.score.measureCount && value.score.noteCount === value.entry.score.noteCount;
  if (value.entry.kind === "midi") return isArtifactMidiPreview(value.midi) && value.midi.omittedNoteCount === 0 &&
    value.midi.noteCount === value.entry.midi.noteCount && value.midi.durationBeats === value.entry.midi.durationBeats;
  if (value.entry.kind === "tool") return Array.isArray(value.presets) && value.presets.length === Math.min(value.entry.tool.presetCount, 24) &&
    value.presets.every(preset => object(preset) && isArtifactLabel(preset.name));
  return true;
}

export function isMaterialLibraryResponse(value: unknown): value is MaterialLibraryResponse {
  if (!object(value) || !storageId(value.sessionId)) return false;
  const keys = Object.keys(value).length;
  if ("page" in value) return keys === 2 && isPage(value.page);
  if ("detail" in value) return keys === 2 && isDetail(value.detail);
  if ("passagePreview" in value) return keys === 3 && libraryId(value.id) && (isScorePassagePreview(value.passagePreview) || isPassageNotationPreview(value.passagePreview));
  if ("artifact" in value) return keys === 2 && isArtifactRef(value.artifact) && kind(value.artifact.kind);
  if ("removed" in value) return keys === 2 && typeof value.removed === "boolean";
  if ("favoriteId" in value) return keys === 2 && libraryId(value.favoriteId);
  return keys === 1;
}
