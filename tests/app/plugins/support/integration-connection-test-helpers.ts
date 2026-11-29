import type { AudioServiceConnection } from "../../../../src/audio-services/contracts.js";
import {
  migrateAudioServiceConnection,
  normalizePluginIntegrationConnection,
  type PluginIntegrationConnection,
  type IntegrationConnectionsSettingsPatch,
} from "../../../../src/plugins/integration-connections.js";
import { saveGlobalSettings } from "../../../../src/storage/settings.js";
import type { RuntimeIntegrationConnection } from "../../../../src/app/plugins/integration-connections.js";

export type AudioConnectionFixture = AudioServiceConnection & { baseUrl?: string };

export function integrationConnectionFixture(
  input: AudioConnectionFixture,
): PluginIntegrationConnection {
  const connection = migrateAudioServiceConnection(input);
  if (input.baseUrl === undefined) return connection;
  return normalizePluginIntegrationConnection({ ...connection, configuration: { ...connection.configuration, baseUrl: input.baseUrl } });
}

export function integrationConnectionUpsert(
  expectedRevision: string,
  input: AudioConnectionFixture,
  includeSecrets = true,
): IntegrationConnectionsSettingsPatch {
  const connection = integrationConnectionFixture(input);
  const { secrets, ...fields } = connection;
  return {
    action: "upsert",
    expectedRevision,
    connection: { ...fields, ...(includeSecrets ? { secrets } : {}) },
  };
}

export function saveIntegrationConnection(
  storageDirectory: string,
  expectedRevision: string,
  input: AudioConnectionFixture,
) {
  return saveGlobalSettings(storageDirectory, {
    integrationConnections: integrationConnectionUpsert(expectedRevision, input),
  });
}

export function runtimeIntegrationConnectionFixture(
  input: AudioConnectionFixture,
): RuntimeIntegrationConnection {
  const connection = integrationConnectionFixture(input);
  const { baseUrl } = connection.configuration;
  return {
    ...connection,
    provider: input.provider,
    apiKey: input.apiKey,
    ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
    ...(input.callbackUrl === undefined ? {} : { callbackUrl: input.callbackUrl }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
  };
}
