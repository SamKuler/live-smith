import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { AudioJob, AudioOperation, AudioProvider } from "../../audio-services/contracts.js";
import {
  builtInAudioPluginById,
} from "../../plugins/builtins/index.js";
import type { BuiltInAudioPluginDefinition } from "../../plugins/builtins/contracts.js";
import type { BuiltInIntegrationConnectionChoice } from "../../plugins/builtins/contracts.js";
import {
  isPluginIntegrationConnection,
  type PluginIntegrationConnection,
} from "../../plugins/integration-connections.js";
import { loadAgentSettings } from "../../storage/settings.js";
import {
  SunoSessions,
  SunoSessionStorageError,
  type StoredSunoSession,
} from "../../storage/suno-sessions.js";

/** Private only: never serialize this record into tool schemas or UI state. */
export interface RuntimeIntegrationConnection extends PluginIntegrationConnection {
  provider: AudioProvider;
  apiKey: string;
  modelId?: string;
  callbackUrl?: string;
  baseUrl?: string;
  sunoSession?: Readonly<StoredSunoSession>;
}

/** Private credential value used only by the host's error redaction boundary. */
export function integrationConnectionSecret(connection: RuntimeIntegrationConnection): string {
  return connection.sunoSession?.clientToken ?? connection.apiKey;
}

export function integrationConnectionFingerprint(
  connection: RuntimeIntegrationConnection,
): string {
  // SunoAPI task IDs are local to an explicitly configured service.
  // Other providers keep their persisted credential ownership format.
  const owner = connection.provider === "suno"
    ? connection.sunoSession?.accountId
    : connection.apiKey;
  if (!owner) throw new Error("Integration Connection credential owner is unavailable.");
  const identity = [connection.provider, owner];
  if (connection.provider === "sunoapi") {
    if (!connection.baseUrl) throw new Error("The SunoAPI service base URL is unavailable.");
    identity.push(connection.baseUrl);
  }
  return hashIntegrationIdentity(identity);
}

function hashIntegrationIdentity(identity: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export const SUNOAPI_RESUME_CONNECTION_REQUIRED =
  "Resume requires the SunoAPI service base URL and API key used to submit this job. For jobs saved before an address was recorded, use the audio already saved in this Session.";

/** Private send snapshot; only credential-free choices may enter model tools. */
export async function captureIntegrationConnections(
  storageDirectory: string | undefined,
): Promise<RuntimeIntegrationConnection[]> {
  if (!storageDirectory) return [];
  const settings = await loadAgentSettings(storageDirectory);
  const result: RuntimeIntegrationConnection[] = [];
  for (const connection of settings.integrationConnections?.connections ?? []) {
    if (!isPluginIntegrationConnection(connection) || !connection.enabled ||
        !builtInAudioPluginById(connection.pluginId)) continue;
    try {
      const credential = await runtimeConnection(storageDirectory, connection);
      if (credential) result.push(Object.freeze(credential));
    } catch (error) {
      // Account-level availability is already reported by the session manager.
      // A damaged credential must not disable healthy accounts or ordinary chat.
      if (!(error instanceof SunoSessionStorageError)) throw error;
    }
  }
  return result;
}

async function runtimeConnection(
  storageDirectory: string,
  connection: PluginIntegrationConnection,
): Promise<RuntimeIntegrationConnection | undefined> {
  const plugin = requiredPlugin(connection);
  const { baseUrl, callbackUrl, modelId } = connection.configuration;
  if (plugin.connection.baseUrl && !baseUrl) return undefined;
  const runtime = {
    ...connection,
    provider: plugin.provider,
    apiKey: connection.secrets.apiKey ?? "",
    ...(modelId === undefined ? {} : { modelId }),
    ...(callbackUrl === undefined ? {} : { callbackUrl }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
  };
  if (plugin.provider !== "suno") return runtime.apiKey ? runtime : undefined;
  const session = await new SunoSessions(storageDirectory).load(connection.id);
  return session
    ? { ...runtime, sunoSession: Object.freeze({ ...session }) }
    : undefined;
}

export async function availableIntegrationConnections(
  storageDirectory: string | undefined,
): Promise<BuiltInIntegrationConnectionChoice[]> {
  return (await captureIntegrationConnections(storageDirectory))
    .map(({ id, name, pluginId, provider, modelId }) => ({
      id,
      name,
      pluginId,
      provider,
      ...(modelId === undefined ? {} : { modelId }),
    }));
}

export async function resolveIntegrationConnection(
  storageDirectory: string | undefined,
  connectionId: string,
  operation: AudioOperation,
  admittedConnections?: readonly RuntimeIntegrationConnection[],
  resumingJob?: Pick<AudioJob, "provider" | "connectionFingerprint">,
): Promise<RuntimeIntegrationConnection> {
  if (!storageDirectory) {
    throw new Error("Integration Connections require private persistent storage.");
  }
  const admitted = admittedConnections?.find((entry) => entry.id === connectionId);
  if (admittedConnections && !admitted) {
    throw new Error("The selected Integration Connection was not admitted for this request. Send a new request to use its saved configuration.");
  }
  const settings = await loadAgentSettings(storageDirectory);
  const saved = settings.integrationConnections?.connections.find(
    (entry) => entry.id === connectionId,
  );
  const savedPluginConnection = saved && isPluginIntegrationConnection(saved) ? saved : undefined;
  const plugin = savedPluginConnection && builtInAudioPluginById(savedPluginConnection.pluginId);
  const sunoApiResume = resumingJob?.provider === "sunoapi" && plugin?.provider === "sunoapi";
  const savedKey = savedPluginConnection?.secrets.apiKey;
  // The historical fingerprint identifies an unbound job but cannot establish a service address.
  if (sunoApiResume && savedKey &&
      resumingJob.connectionFingerprint === hashIntegrationIdentity(["sunoapi", savedKey])) {
    throw new Error("This SunoAPI job's original service address was never recorded. Recovery is limited to audio already saved in this Session.");
  }
  const connection = savedPluginConnection?.enabled && plugin
    ? await runtimeConnection(storageDirectory, savedPluginConnection)
    : undefined;
  if (!connection) {
    if (sunoApiResume) throw new Error(SUNOAPI_RESUME_CONNECTION_REQUIRED);
    if (savedPluginConnection?.enabled && plugin?.connection.baseUrl && !savedPluginConnection.configuration.baseUrl) {
      throw new Error("Enter the SunoAPI service base URL and API key in Settings → Extensions.");
    }
    throw new Error("The selected Integration Connection is unavailable. Enable it in Settings → Extensions.");
  }
  if (admitted && (
    connection.name !== admitted.name ||
    connection.pluginId !== admitted.pluginId ||
    connection.enabled !== admitted.enabled ||
    !isDeepStrictEqual(connection.configuration, admitted.configuration) ||
    !isDeepStrictEqual(connection.secrets, admitted.secrets) ||
    connection.sunoSession?.accountId !== admitted.sunoSession?.accountId
  )) {
    throw new Error("The selected Integration Connection changed after this request was admitted. Send a new request to use its saved configuration.");
  }
  if (!requiredPlugin(connection).audio.operations.includes(operation)) {
    throw new Error("The selected Integration Connection does not expose this tool.");
  }
  // Clerk rotates __session while preserving the verified account owner. Use
  // the current private credential after all user-controlled owner fields match.
  return admitted && connection.provider !== "suno" ? admitted : connection;
}

function requiredPlugin(
  connection: Pick<PluginIntegrationConnection, "pluginId">,
): BuiltInAudioPluginDefinition {
  const plugin = builtInAudioPluginById(connection.pluginId);
  if (!plugin) {
    throw new Error("The selected Integration Connection Plugin is unavailable.");
  }
  return plugin;
}
