import { LiveSetChangedError } from "../../live/set-identity.js";
import { throwIfAborted } from "../../runtime/host.js";
import { MidiArtifactStorageError } from "../../storage/midi-artifacts.js";
import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import { ToolArtifactStorageError } from "../../storage/tool-artifacts.js";

/** Storage backends can throw filesystem errors containing private host paths. */
export async function interactiveStorage<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (isStorageCommitOutcomeUnknownError(error)) throw error;
    throwIfAborted(signal);
    if (error instanceof LiveSetChangedError || error instanceof ToolArtifactStorageError || error instanceof MidiArtifactStorageError) throw error;
    throw new Error("Interactive tool storage could not be confirmed. Check the Session and recover the existing run before retrying.");
  }
}
