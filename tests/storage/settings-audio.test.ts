import { readStoredText, writeStoredBytes, STORAGE_DATABASE_NAME } from "../../src/storage/sqlite.js";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { availableIntegrationConnections, resolveIntegrationConnection } from "../../src/app/plugins/integration-connections.js";
import { parseCommandInput, parseSendInput } from "../../src/app/chat/chat-bridge-http.js";
import {
  LEGACY_AUDIO_SERVICE_ID,
  type AudioServiceConnection,
} from "../../src/audio-services/contracts.js";
import {
  cloneAgentSettings,
  freshEmptyAgentSettings,
  isAudioServiceCallbackUrl,
} from "../../src/model/profile.js";
import { builtInAudioPluginId } from "../../src/plugins/builtins/index.js";
import {
  MAX_INTEGRATION_CONNECTIONS,
  integrationConnectionsView,
  migrateAudioServiceConnection,
  normalizeIntegrationConnection,
  type PluginIntegrationConnection,
  type IntegrationConnectionsSettingsPatch,
} from "../../src/plugins/integration-connections.js";
import { decodeAgentSettings } from "../../src/storage/settings-migrations.js";
import { loadAgentSettings, saveGlobalSettings } from "../../src/storage/settings.js";

function legacyConnection(
  overrides: Partial<AudioServiceConnection> = {},
): AudioServiceConnection {
  return {
    id: "audio-work",
    name: "Work separation",
    provider: "lalal",
    enabled: true,
    apiKey: "fixture-work",
    ...overrides,
  };
}

function connection(
  overrides: Partial<AudioServiceConnection> = {},
): PluginIntegrationConnection {
  return migrateAudioServiceConnection(legacyConnection(overrides));
}

function upsert(
  expectedRevision = "0",
  overrides: Partial<AudioServiceConnection> = {},
  includeSecrets = true,
): IntegrationConnectionsSettingsPatch {
  const normalized = connection(overrides);
  const { secrets, ...fields } = normalized;
  return {
    action: "upsert",
    expectedRevision,
    connection: { ...fields, ...(includeSecrets ? { secrets } : {}) },
  };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "live-smith-integration-settings-"));
  return {
    directory,
    file: join(directory, "live-smith-settings.json"),
    save: (integrationConnections: IntegrationConnectionsSettingsPatch) =>
      saveGlobalSettings(directory, { integrationConnections }),
  };
}

test("Plugin-owned Connection settings round-trip, deep clone, and hide secrets", () => {
  const original = freshEmptyAgentSettings();
  assert.equal(decodeAgentSettings(original).integrationConnections, undefined);
  assert.deepEqual(integrationConnectionsView(undefined), { connections: [], revision: "0" });
  const settings = {
    ...original,
    integrationConnections: {
      connections: [
        connection(),
        connection({
          id: "audio-music",
          name: "Music",
          provider: "elevenlabs",
          modelId: "music_v2",
        }),
      ],
      revision: "19",
    },
  };
  assert.deepEqual(decodeAgentSettings(settings), settings);
  const clone = cloneAgentSettings(settings);
  clone.integrationConnections!.connections[0]!.secrets.apiKey = "replacement";
  assert.equal(settings.integrationConnections.connections[0]!.secrets.apiKey, "fixture-work");
  const view = integrationConnectionsView(settings.integrationConnections);
  assert.equal(view.connections.length, 2);
  assert.equal(view.connections[1]!.configuration!.modelId, "music_v2");
  assert.deepEqual(view.connections[0]!.configuredSecrets, ["apiKey"]);
  assert.doesNotMatch(JSON.stringify(view), /fixture-work|"secrets"|"apiKey":/);
});

test("schema v8 audioServices migrate losslessly to schema v10 Integration Connections", () => {
  const { interfaceMode, interfaceModeRevision, sessionTabs, sessionTabsRevision, ...historical } = freshEmptyAgentSettings();
  const source = {
    ...historical,
    schemaVersion: 8,
    audioServices: {
      revision: "7",
      connections: [
        legacyConnection(),
        legacyConnection({
          id: "music",
          name: "Music",
          provider: "elevenlabs",
          modelId: "music_v2",
          apiKey: "fixture-music",
        }),
      ],
    },
  };
  const decoded = decodeAgentSettings(source);
  assert.equal(decoded.schemaVersion, 10);
  assert.deepEqual(decoded.integrationConnections, {
    revision: "7",
    connections: [connection(), connection({
      id: "music",
      name: "Music",
      provider: "elevenlabs",
      modelId: "music_v2",
      apiKey: "fixture-music",
    })],
  });
  assert.equal(Object.hasOwn(decoded, "audioServices"), false);
});

test("SunoAPI enabling requires a service base URL, callback and key", async () => {
  const { directory, file, save } = await fixture();
  await save(upsert());
  const suno = connection({
    id: "suno-api",
    name: "Third-party music",
    provider: "sunoapi",
    enabled: false,
    apiKey: "",
  });
  const disabled = await save({ action: "upsert", expectedRevision: "1", connection: suno });
  const before = await readStoredText(directory, file);
  await assert.rejects(save({ action: "upsert", expectedRevision: "2", connection: {
    ...suno,
    enabled: true,
    secrets: { apiKey: "fixture-suno" },
  } }), /SunoAPI service base URL/i);
  const baseUrl = "https://api.example.com/music";
  await assert.rejects(save({ action: "upsert", expectedRevision: "2", connection: {
    ...suno, enabled: true, configuration: { baseUrl }, secrets: { apiKey: "fixture-suno" },
  } }), /callback/i);
  const callbackUrl = "https://hooks.example.com/%E9%9F%B3%E4%B9%90";
  await assert.rejects(save({ action: "upsert", expectedRevision: "2", connection: {
    ...suno,
    enabled: true,
    configuration: { baseUrl, callbackUrl },
  } }), /API key/);
  assert.equal(await readStoredText(directory, file), before);
  const saved = await save({ action: "upsert", expectedRevision: "2", connection: {
    ...suno,
    enabled: true,
    configuration: { baseUrl: "HTTPS://API.Example.com:443/music///", callbackUrl, modelId: "V4_5ALL" },
    secrets: { apiKey: "fixture-suno" },
  } });
  assert.equal(saved.integrationConnections?.lastChangeTouchesAudio, true);
  assert.deepEqual(saved.integrationConnections!.connections[0], disabled.integrationConnections!.connections[0]);
  const clone = cloneAgentSettings(saved);
  clone.integrationConnections!.connections[1]!.configuration!.callbackUrl = "https://other.example.com/hook";
  assert.equal(saved.integrationConnections!.connections[1]!.configuration!.callbackUrl, callbackUrl);
  assert.deepEqual(integrationConnectionsView(saved.integrationConnections).connections[1]!.configuration, {
    baseUrl, callbackUrl, modelId: "V4_5ALL",
  });
  assert.doesNotMatch(JSON.stringify(integrationConnectionsView(saved.integrationConnections)), /fixture-suno|"secrets"/);
  await assert.rejects(save({ action: "upsert", expectedRevision: "3", connection: {
    ...suno,
    enabled: true,
    configuration: { baseUrl, callbackUrl: "https://hooks.example.com/%66ixture-suno" },
    secrets: { apiKey: "fixture-suno" },
  } }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /callback URL must not contain API credentials/);
    assert.doesNotMatch(error.message, /fixture-suno/);
    return true;
  });
});

test("an addressless saved SunoAPI connection loads without making tools available", async () => {
  const { directory, file, save } = await fixture();
  const legacy = connection({ provider: "sunoapi", id: "legacy-suno", callbackUrl: "https://hooks.example.com/callback" });
  await writeStoredBytes(directory, file, Buffer.from(JSON.stringify({
    ...freshEmptyAgentSettings(), integrationConnections: { revision: "1", connections: [legacy] },
  })));
  assert.deepEqual((await loadAgentSettings(directory)).integrationConnections!.connections, [legacy]);
  assert.deepEqual(await availableIntegrationConnections(directory), []);
  await assert.rejects(resolveIntegrationConnection(directory, legacy.id, "generate_music"), /base URL and API key/);

  const other = await save(upsert("1", { id: "other", name: "Other connection" }));
  assert.deepEqual(other.integrationConnections!.connections[0], legacy);
  assert.equal((await availableIntegrationConnections(directory)).length, 1);
  const { secrets: _old, ...fields } = legacy;
  const patch = { action: "upsert" as const, expectedRevision: "2", connection: fields };
  const stored = await readStoredText(directory, file);
  await assert.rejects(save(patch), /SunoAPI service base URL/);
  const baseUrl = "https://api.example.com";
  const configuration = { ...legacy.configuration, baseUrl };
  await assert.rejects(save({ ...patch, connection: { ...fields, configuration } }), /API key/);
  assert.equal(await readStoredText(directory, file), stored);
  await save({ ...patch, connection: { ...fields, configuration, secrets: { apiKey: "fixture-new-address" } } });
  const runtime = await resolveIntegrationConnection(directory, legacy.id, "generate_music");
  assert.equal(runtime.baseUrl, baseUrl);
  assert.equal(runtime.apiKey, "fixture-new-address");
});

test("SunoAPI save retains credentials only for the same canonical address", async () => {
  const { directory, save } = await fixture();
  const original = connection({
    provider: "sunoapi", callbackUrl: "https://hooks.example.com/callback", apiKey: "fixture-original",
  });
  const { secrets, ...fields } = original;
  const patch = (expectedRevision: string, baseUrl: string, enabled = true) => ({
    action: "upsert" as const, expectedRevision, connection: {
      ...fields, enabled, configuration: { ...fields.configuration, baseUrl },
    },
  });
  const canonical = "https://api.example.com/music";
  const first = patch("0", canonical);
  await save({ ...first, connection: { ...first.connection, secrets } });
  await save(patch("1", "https://API.example.com:443/music/"));
  assert.equal((await resolveIntegrationConnection(directory, original.id, "generate_music")).apiKey, "fixture-original");
  await assert.rejects(save(patch("2", "https://api.example.com/other")), /API key/);

  // Use the old key in the address while rotating or discarding it.
  const credentialAddress = "https://api.example.com/other/%66IXTURE-original";
  const changingKey = patch("2", credentialAddress);
  for (const replacement of [
    { ...changingKey, connection: { ...changingKey.connection, secrets: { apiKey: "fixture-new-key" } } },
    patch("2", credentialAddress, false),
  ]) {
    await assert.rejects(save(replacement), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /API base URL without API credentials/);
      assert.doesNotMatch(error.message, /fixture-original|fixture-new-key/i);
      return true;
    });
  }
  const afterRejected = await loadAgentSettings(directory);
  assert.equal(afterRejected.integrationConnections!.revision, "2");
  assert.equal(integrationConnectionsView(afterRejected.integrationConnections).connections[0]!.configuration!.baseUrl, canonical);
  assert.equal((await resolveIntegrationConnection(directory, original.id, "generate_music")).apiKey, "fixture-original");

  const disabled = await save(patch("2", "https://api.example.com/other", false));
  assert.deepEqual(disabled.integrationConnections?.connections[0]?.secrets, {});
  await assert.rejects(save(patch("3", "https://api.example.com/other")), /API key/);
});

test("Plugin connection descriptors own model, callback and base URL fields", () => {
  const platform = connection({
    id: "suno-platform",
    name: "Official Suno",
    provider: "suno-platform",
    enabled: false,
    apiKey: "",
  });
  assert.throws(() => normalizeIntegrationConnection({
    ...platform,
    configuration: { modelId: "v6" },
  }), /unsupported configuration/u);
  assert.throws(() => normalizeIntegrationConnection({
    ...platform,
    configuration: { callbackUrl: "https://example.test/hook" },
  }), /unsupported configuration/u);
  assert.throws(() => normalizeIntegrationConnection({
    ...platform,
    configuration: { baseUrl: "https://api.example.com" },
  }), /unsupported configuration/u);
  const command = {
    kind: "save_global_settings",
    integrationConnections: upsert("0", {
      provider: "elevenlabs",
      modelId: "m".repeat(128),
    }),
  };
  assert.deepEqual(parseCommandInput(command), command);
  assert.throws(() => parseCommandInput({
    ...command,
    integrationConnections: upsert("0", {
      provider: "elevenlabs",
      modelId: "m".repeat(129),
    }),
  }));
});

test("callback validation rejects malformed or credential-bearing values without reflecting input", () => {
  for (const callbackUrl of [
    "",
    "ftp://hooks.example.com/cb",
    "https://fixture-secret@hooks.example.com/cb",
    "https://%66ixture-secret@hooks.example.com/cb",
    "https://hooks.example.com/cb#fixture-secret",
    "https://hooks.example.com\\@localhost/cb",
    "https://hooks.example.com/c b",
    "https://hooks.example.com/%",
    "https://hooks.example.com/%GG",
    "https://hooks.example.com/%C0%AF",
    "https://hooks.example.com/" + "a".repeat(2048),
    null,
  ]) {
    const candidate = connection({ provider: "sunoapi", enabled: false, apiKey: "fixture-secret" });
    assert.throws(() => normalizeIntegrationConnection({
      ...candidate,
      configuration: { callbackUrl },
    }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /callback|configuration/i);
      assert.doesNotMatch(error.message, /fixture-secret/);
      return true;
    });
  }
  for (const callbackUrl of [
    "http://localhost:8787/cb?token=fixture",
    "https://127.0.0.1:9443/cb?stage=done",
    "https://hooks.example.com./cb?",
  ]) assert.equal(isAudioServiceCallbackUrl(callbackUrl), true, callbackUrl);
});

test("historical single LALAL connection migrates on read and the next write persists only schema v10", async () => {
  const { directory, file, save } = await fixture();
  const { interfaceMode, interfaceModeRevision, sessionTabs, sessionTabsRevision, ...historical } = freshEmptyAgentSettings();
  const source = JSON.stringify({
    ...historical,
    schemaVersion: 8,
    audioService: {
      provider: "lalal",
      enabled: true,
      apiKey: "fixture-legacy",
      revision: "9007199254740999",
    },
  });
  await writeStoredBytes(directory, file, Buffer.from(source));
  const loaded = await loadAgentSettings(directory);
  assert.deepEqual(loaded.integrationConnections, {
    revision: "9007199254740999",
    connections: [connection({
      id: LEGACY_AUDIO_SERVICE_ID,
      name: "LALAL.AI",
      apiKey: "fixture-legacy",
    })],
  });
  assert.equal(await readStoredText(directory, file), source);
  const { secrets: _omitted, ...fields } = loaded.integrationConnections!.connections[0]!;
  const saved = await save({
    action: "upsert",
    expectedRevision: loaded.integrationConnections!.revision,
    connection: { ...fields, name: "Migrated" },
  });
  assert.equal(saved.integrationConnections?.revision, "9007199254741000");
  assert.equal(saved.integrationConnections?.connections[0]!.secrets.apiKey, "fixture-legacy");
  const persisted = JSON.parse(await readStoredText(directory, file));
  assert.equal(persisted.schemaVersion, 10);
  assert.equal(Object.hasOwn(persisted, "audioService"), false);
  assert.equal(Object.hasOwn(persisted, "audioServices"), false);
});

test("corrupt collections and Connection fields fail without reflecting secrets", () => {
  const valid = { connections: [connection()], revision: "0" };
  for (const value of [
    null,
    {},
    { ...valid, revision: "01" },
    { ...valid, endpoint: "fixture-secret" },
    { ...valid, connections: [connection(), connection()] },
    { ...valid, connections: [connection(), connection({ id: "other", name: "work SEPARATION" })] },
    { ...valid, connections: Array.from({ length: MAX_INTEGRATION_CONNECTIONS + 1 }, (_, index) =>
      connection({ id: `c${index}`, name: `C${index}` })) },
    ...[
      { id: "../audio" },
      { name: " " },
      { pluginId: "missing.plugin" },
      { configuration: { unknown: "value" } },
      { secrets: { apiKey: "fixture-secret\nheader" } },
      { secrets: { apiKey: "x".repeat(4_097) } },
    ].map((fields) => ({ ...valid, connections: [{ ...connection(), ...fields }] })),
  ]) {
    assert.throws(() => decodeAgentSettings({
      ...freshEmptyAgentSettings(),
      integrationConnections: value,
    }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /fixture-secret/);
      return true;
    });
  }
});

test("same-Plugin accounts preserve independent secrets; Plugin switches never inherit them", async () => {
  const { directory, file, save } = await fixture();
  await save(upsert());
  await save(upsert("1", { id: "audio-personal", name: "Personal", apiKey: "fixture-personal" }));
  await save(upsert("2", {
    id: "audio-music",
    name: "Music",
    provider: "elevenlabs",
    apiKey: "fixture-music",
  }));
  const renamed = connection({ name: "Work renamed", enabled: false, apiKey: "" });
  const { secrets: _secret, ...renamedFields } = renamed;
  const edited = await save({ action: "upsert", expectedRevision: "3", connection: renamedFields });
  assert.deepEqual(edited.integrationConnections?.connections.map((entry) => entry.secrets.apiKey),
    ["fixture-work", "fixture-personal", "fixture-music"]);
  await saveGlobalSettings(directory, { uiLanguage: "zh-CN" });
  assert.deepEqual((await loadAgentSettings(directory)).integrationConnections, edited.integrationConnections);
  const cleared = await save(upsert("4", { enabled: false, apiKey: "" }));
  assert.deepEqual(cleared.integrationConnections?.connections.map((entry) => [entry.enabled, entry.secrets.apiKey ?? ""]),
    [[false, ""], [true, "fixture-personal"], [true, "fixture-music"]]);
  const removed = await save({ action: "remove", connectionId: "audio-personal", expectedRevision: "5" });
  assert.deepEqual(removed.integrationConnections?.connections.map((entry) => entry.id), ["audio-work", "audio-music"]);
  assert.doesNotMatch(await readStoredText(directory, file), /fixture-work|fixture-personal/);
  assert.equal((await stat(join(directory, STORAGE_DATABASE_NAME))).mode & 0o777, 0o600);

  const switched = connection({ provider: "suno", enabled: true, apiKey: "" });
  const { secrets: _none, ...switchedFields } = switched;
  const website = await save({ action: "upsert", expectedRevision: "6", connection: switchedFields });
  assert.equal(website.integrationConnections?.connections[0]!.pluginId, builtInAudioPluginId("suno"));
  assert.deepEqual(website.integrationConnections?.connections[0]!.secrets, {});
});

test("stale, invalid, and missing-target writes are atomic; one collection revision wins", async () => {
  const { directory, file, save } = await fixture();
  await save(upsert());
  const before = await readStoredText(directory, file);
  await assert.rejects(save(upsert("0", { apiKey: "fixture-stale" })), /changed in another window/);
  await assert.rejects(save({ action: "remove", connectionId: "missing", expectedRevision: "1" }), /no longer exists/);
  await assert.rejects(save(upsert("1", { id: "duplicate-name" })), /unique/);
  const invalidMissingKey = connection({ enabled: false, apiKey: "" });
  await assert.rejects(save({
    action: "upsert",
    expectedRevision: "1",
    connection: { ...invalidMissingKey, enabled: true },
  }), /API key/);
  assert.equal(await readStoredText(directory, file), before);
  const results = await Promise.allSettled([
    save(upsert("1", { apiKey: "fixture-one" })),
    save(upsert("1", { apiKey: "fixture-two" })),
    saveGlobalSettings(directory, { showContextUsage: false }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
  const stored = await loadAgentSettings(directory);
  assert.equal(stored.integrationConnections?.revision, "2");
  assert.equal(stored.showContextUsage, false);
  await assert.rejects(
    saveGlobalSettings(undefined, { integrationConnections: upsert() }),
    /persistent private storage/,
  );
});

test("Bridge accepts only strict Integration Connection patches and Send cannot carry them", () => {
  const withoutSecret = upsert("0", { enabled: false, apiKey: "" }, false);
  for (const patch of [
    upsert(),
    withoutSecret,
    { action: "remove", expectedRevision: "3", connectionId: "old" },
  ]) {
    const command = { kind: "save_global_settings", integrationConnections: patch };
    assert.deepEqual(parseCommandInput(command), command);
  }
  const resume = { kind: "resume_audio_job", sessionId: "session-1", jobId: "job-1" };
  assert.deepEqual(parseCommandInput(resume), resume);
  for (const patch of [
    null,
    {},
    { ...upsert(), expectedRevision: "01" },
    { ...upsert(), connection: { ...connection(), secrets: { apiKey: null } } },
    { ...upsert(), connection: { ...connection(), enabled: "true" } },
    { ...upsert(), serviceId: "foreign" },
    { action: "remove", expectedRevision: "0", connectionId: "../bad" },
    { action: "remove", expectedRevision: "0", connectionId: "ok", connection: connection() },
  ]) {
    assert.throws(() => parseCommandInput({ kind: "save_global_settings", integrationConnections: patch }));
  }
  for (const command of [
    { ...resume, jobId: "../job" },
    { ...resume, apiKey: "fixture-secret" },
    { kind: "save_global_settings", audioServices: { connections: [], revision: "0" } },
    { kind: "save_global_settings", integrationConnections: upsert(), uiLanguage: "en" },
  ]) assert.throws(() => parseCommandInput(command));
  assert.throws(() => parseSendInput({
    prompt: "split",
    sessionId: "s1",
    integrationConnections: {},
  }));
});
