import assert from "node:assert/strict";
import test from "node:test";
import { readInlineHelp } from "../support/inline-help.js";
import { isAudioServiceCallbackUrl } from "../../../src/model/profile.js";
import { builtInAudioPluginId } from "../../../src/plugins/builtins/index.js";
import { integrationConnectionFixture } from "../../app/plugins/support/integration-connection-test-helpers.js";
import { chatDialogStateForWire, serializeChatStateForHtml } from "../../../src/ui/chat-state.js";
import { audioParameterGroups } from "../../../src/plugins/builtins/parameter-panel.js";
import { commandCalls, createDialogHarness } from "../support/chat-dialog.test-harness.js";
import { audioCommands, audioState, broadcast, integrationConnectionView, job,
  musicService, service, sunoService, toggle, selectAudioService } from "../support/chat-dialog.audio-test-helpers.js";

test("Add SunoAPI requires a service address and callback to enable, keeps other services, and round-trips redacted configuration", async () => {
  const state = audioState([service, musicService]);
  const harness = await createDialogHarness(state);
  try {
    assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceBaseUrlField")!.hidden, true);
    assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceCallbackField")!.hidden, true);
    harness.click("#addAudioServiceButton");
    harness.input("#audioServiceName", "My SunoAPI");
    harness.select("#audioServiceProvider", "sunoapi");
    assert.equal(harness.document.querySelector<HTMLOptionElement>('#audioServiceProvider option[value="sunoapi"]')!.disabled, false);
    assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceCallbackField")!.hidden, false);
    const baseUrl = harness.document.querySelector<HTMLInputElement>("#audioServiceBaseUrl")!;
    assert.equal(baseUrl.closest<HTMLElement>(".field")!.hidden, false);
    assert.equal(baseUrl.value, "");
    assert.equal(baseUrl.placeholder, "");
    const callback = harness.document.querySelector<HTMLInputElement>("#audioServiceCallback")!;
    assert.equal(callback.value, "");
    assert.equal(callback.placeholder, "");
    const disclosure = harness.document.querySelector<HTMLButtonElement>("#audioServiceDisclosure")!;
    assert.equal(disclosure.getAttribute("aria-label"), "Audio provider help");
    assert.match(readInlineHelp(disclosure), /configured SunoAPI service/);
    assert.equal(
      harness.document.querySelector("#audioServiceProvider")!.getAttribute("aria-describedby"),
      "audioServiceOperations",
    );
    const callbackHelp = harness.document.querySelector<HTMLButtonElement>("#audioServiceCallbackHint")!;
    assert.equal(callbackHelp.getAttribute("aria-label"), "Callback URL help");
    assert.match(readInlineHelp(callbackHelp), /HTTP or HTTPS callback URL.*SunoAPI service/);
    const requirement = harness.document.getElementById(callback.getAttribute("aria-describedby") ?? "");
    assert.ok(requirement && !requirement.closest("[hidden]"));
    assert.match(requirement.textContent ?? "", /required when enabled.*HTTP\(S\) URL/i);
    assert.match(harness.document.querySelector("#audioServiceModelHint")!.textContent!, /V6/);
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceModel")!.getAttribute("list"), "audioServiceModelOptions");
    assert.deepEqual(Array.from(harness.document.querySelectorAll<HTMLOptionElement>("#audioServiceModelOptions option"))
      .map((option) => option.value), ["V6", "V6_WILD", "V6_MINI", "V5_5", "V5", "V4_5PLUS", "V4_5ALL", "V4_5", "V4"]);
    harness.input("#audioServiceApiKey", "fixture-suno-ui");
    toggle(harness, true);
    assert.equal(baseUrl.required, true);
    assert.equal(callback.required, true);
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    assert.equal(audioCommands(harness).length, 0);
    assert.equal(harness.document.activeElement?.id, baseUrl.id);
    harness.input("#audioServiceBaseUrl", "https://AUDIO.example.com/music/");
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    assert.equal(audioCommands(harness).length, 0);
    assert.equal(harness.document.activeElement?.id, callback.id);
    harness.input("#audioServiceCallback", sunoService.callbackUrl);
    harness.holdNextCommand();
    harness.click("#saveAudioServiceButton");
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceApiKey")!.value, "");
    assert.doesNotMatch(JSON.stringify(harness.readBootstrappedClientStateReference()), /fixture-suno-ui/);
    harness.releaseHeldCommand();
    await harness.settle();
    const patch = audioCommands(harness)[0]!.integrationConnections;
    if (patch.action !== "upsert") throw new Error("Expected upsert");
    assert.deepEqual(patch.connection, {
      id: patch.connection.id,
      name: "My SunoAPI",
      pluginId: builtInAudioPluginId("sunoapi"),
      enabled: true,
      configuration: { callbackUrl: sunoService.callbackUrl, baseUrl: sunoService.baseUrl },
      secrets: { apiKey: "fixture-suno-ui" },
    });
    assert.equal(harness.document.querySelector<HTMLButtonElement>("#saveAudioServiceButton")!.disabled, true);
    selectAudioService(harness, musicService.id);
    assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceCallbackField")!.hidden, true);
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceModel")!.value, musicService.modelId);
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "API key configured");
    selectAudioService(harness, patch.connection.id);
    assert.equal(callback.value, sunoService.callbackUrl);
    assert.equal(baseUrl.value, sunoService.baseUrl);
    harness.input("#audioServiceModel", "V4_5ALL");
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    const updated = audioCommands(harness).at(-1)!.integrationConnections;
    if (updated.action !== "upsert") throw new Error("Expected upsert");
    assert.equal(updated.connection.configuration.callbackUrl, sunoService.callbackUrl);
    assert.equal(updated.connection.configuration.baseUrl, sunoService.baseUrl);
    assert.equal(updated.connection.configuration.modelId, "V4_5ALL");
    assert.equal(Object.hasOwn(updated.connection, "secrets"), false);

    const projection = audioState([service, musicService, sunoService]);
    projection.settings.integrationConnections = {
      revision: "1",
      connections: [service, musicService, sunoService].map((entry) =>
        integrationConnectionFixture({
          id: entry.id,
          name: entry.name,
          provider: entry.provider,
          enabled: entry.enabled,
          apiKey: "fixture-private-suno",
          ...(entry.modelId === undefined ? {} : { modelId: entry.modelId }),
          ...(entry.callbackUrl === undefined ? {} : { callbackUrl: entry.callbackUrl }),
          ...(entry.baseUrl === undefined ? {} : { baseUrl: entry.baseUrl }),
        })),
    };
    const wire = chatDialogStateForWire(projection);
    assert.equal(wire.integrationConnections!.connections[2]!.configuration.callbackUrl, sunoService.callbackUrl);
    assert.equal(wire.integrationConnections!.connections[2]!.configuration.baseUrl, sunoService.baseUrl);
    assert.equal(Object.hasOwn(wire.settings, "integrationConnections"), false);
    assert.doesNotMatch(serializeChatStateForHtml(projection), /fixture-private-suno|fixture-suno-ui/);
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("disabled SunoAPI may omit callback; provider changes clear callback, model and unsaved key", async () => {
  const harness = await createDialogHarness(audioState([sunoService, musicService]));
  try {
    harness.input("#audioServiceApiKey", "fixture-unused");
    harness.select("#audioServiceProvider", "lalal");
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceCallback")!.value, "");
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceModel")!.value, "");
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceApiKey")!.value, "");
    assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceCallbackField")!.hidden, true);
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    const switched = audioCommands(harness)[0]!.integrationConnections;
    if (switched.action !== "upsert") throw new Error("Expected upsert");
    assert.deepEqual(switched.connection, {
      id: sunoService.id,
      name: sunoService.name,
      pluginId: builtInAudioPluginId("lalal"),
      enabled: false,
      configuration: {},
    });
    harness.select("#audioServiceProvider", "sunoapi");
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    const disabled = audioCommands(harness).at(-1)!.integrationConnections;
    if (disabled.action !== "upsert") throw new Error("Expected upsert");
    assert.equal(Object.hasOwn(disabled.connection.configuration, "callbackUrl"), false);
    assert.equal(disabled.connection.enabled, false);
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "No API key configured");
    harness.input("#audioServiceBaseUrl", sunoService.baseUrl);
    harness.input("#audioServiceCallback", sunoService.callbackUrl);
    toggle(harness, true);
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    assert.equal(audioCommands(harness).length, 2);
    assert.equal(harness.document.activeElement?.id, "audioServiceApiKey");
    selectAudioService(harness, musicService.id);
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "API key configured");
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("an enabled legacy connection can fill its address and requires a key for that address", async () => {
  const { baseUrl, ...legacy } = sunoService;
  const harness = await createDialogHarness(audioState([legacy, musicService]));
  const base = "#audioServiceBaseUrl";
  const save = "#saveAudioServiceButton";
  try {
    assert.match(harness.document.querySelector('[data-audio-service-id="audio-sunoapi"]')!.textContent!, /Needs setup/);
    assert.equal(harness.document.querySelector<HTMLInputElement>(base)!.value, "");
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "API key configured");
    harness.input("#audioServiceName", "Legacy SunoAPI");
    harness.click(save);
    assert.equal(harness.document.activeElement?.id, "audioServiceBaseUrl");
    for (const invalid of ["http://remote.example.com", "https://audio.example.com/api/v1/generate", "https://audio.example.com/?q=value"]) {
      harness.input(base, invalid);
      harness.click(save);
      assert.equal(harness.document.activeElement?.id, "audioServiceBaseUrl");
    }
    harness.input(base, baseUrl);
    harness.click(save);
    assert.equal(harness.document.activeElement?.id, "audioServiceApiKey");
    assert.equal(audioCommands(harness).length, 0);
    harness.input("#audioServiceApiKey", "fixture-new-address");
    harness.click(save);
    await harness.settle();
    const patch = audioCommands(harness)[0]!.integrationConnections;
    if (patch.action !== "upsert") assert.fail("Expected an upsert");
    assert.equal(patch.connection.configuration.baseUrl, baseUrl);
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "API key configured");
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("address edits scope the key, discard cleanly and can save a disabled address without a key", async () => {
  const harness = await createDialogHarness(audioState([sunoService]));
  const base = "#audioServiceBaseUrl";
  const key = "#audioServiceApiKey";
  const save = "#saveAudioServiceButton";
  const moved = "https://audio.example.com/other";
  try {
    harness.input(base, "https://AUDIO.example.com:443/music/");
    harness.click(save);
    await harness.settle();
    const equivalent = audioCommands(harness)[0]!.integrationConnections;
    if (equivalent.action !== "upsert") assert.fail("Expected an upsert");
    assert.equal(equivalent.connection.configuration.baseUrl, sunoService.baseUrl);
    assert.equal(equivalent.connection.secrets, undefined);
    assert.equal(harness.document.querySelector<HTMLButtonElement>(save)!.disabled, true);

    harness.input(key, "fixture-staged-original");
    harness.input(base, moved);
    assert.equal(harness.document.querySelector<HTMLInputElement>(key)!.value, "");
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "No API key configured");
    harness.click("#reloadAudioServiceButton");
    assert.equal(harness.document.querySelector<HTMLInputElement>(base)!.value, sunoService.baseUrl);
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "API key configured");

    harness.input(base, moved);
    harness.click(save);
    assert.equal(harness.document.activeElement?.id, "audioServiceApiKey");
    assert.equal(audioCommands(harness).length, 1);
    toggle(harness, false);
    harness.click(save);
    await harness.settle();
    const disabled = audioCommands(harness)[1]!.integrationConnections;
    if (disabled.action !== "upsert") assert.fail("Expected an upsert");
    assert.equal(disabled.connection.enabled, false);
    assert.equal(disabled.connection.configuration.baseUrl, moved);
    assert.equal(disabled.connection.secrets, undefined);
    assert.equal(harness.document.querySelector<HTMLButtonElement>(save)!.disabled, true);
    assert.equal(harness.document.querySelector("#audioServiceKeyStatus")!.textContent, "No API key configured");

    toggle(harness, true);
    harness.click(save);
    assert.equal(audioCommands(harness).length, 2);
    assert.equal(harness.document.activeElement?.id, "audioServiceApiKey");
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("callback input and wire validation reject only malformed or credential-bearing addresses", async () => {
  const state = audioState([sunoService]);
  const harness = await createDialogHarness(state);
  const invalid = ["ftp://hooks.example.com/cb", "https:///hooks.example.com/cb",
    "https://hooks.example.com/cb#", "https://@hooks.example.com/cb",
    "https://%66ixture-secret@hooks.example.com/cb", "https://fixture-secret%3Apass%40hooks.example.com/cb",
    "https://hooks.example.com\\@localhost/cb", "https://hooks.example.com/c b", "https://hooks.example.com/%20",
    "https://hooks.example.com/%5c", "https://hooks.example.com/%0a", "https://hooks.example.com/%GG",
    "https://hooks.example.com/%C0%AF", "https://hooks.example.com/" + "a".repeat(2048)];
  try {
    for (const callbackUrl of invalid) {
      assert.equal(isAudioServiceCallbackUrl(callbackUrl), false, callbackUrl);
      harness.input("#audioServiceCallback", callbackUrl);
      harness.click("#saveAudioServiceButton");
      await harness.settle();
      assert.equal(audioCommands(harness).length, 0, callbackUrl);
      assert.equal(harness.document.activeElement?.id, "audioServiceCallback");
      assert.doesNotMatch(harness.document.querySelector("#status")!.textContent!, /fixture-secret/);
      harness.emitServerEvent(broadcast(state, { revision: "2", connections: [
        integrationConnectionView({ ...sunoService, callbackUrl, name: "Rejected" }),
      ] }));
      await harness.settle();
      assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceName")!.value, sunoService.name);
      assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceConflict")!.hidden, true);
    }
    assert.equal(harness.calls.some((call) => call.url.startsWith("https://")), false);
    harness.input("#audioServiceCallback", "https://hooks.example.com/%66ixture-callback-key");
    harness.input("#audioServiceApiKey", "fixture-callback-key");
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    assert.equal(audioCommands(harness).length, 0);
    assert.match(harness.document.querySelector("#status")!.textContent!, /must not contain API credentials/);
    assert.doesNotMatch(harness.document.querySelector("#status")!.textContent!, /fixture-callback-key/);
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("unknown SunoAPI save cannot consume its draft based on matching visible fields and key presence", async () => {
  const state = audioState([sunoService, musicService]);
  const harness = await createDialogHarness(state);
  const callbackUrl = "https://hooks.example.com/new-callback";
  try {
    harness.input("#audioServiceName", "Keep uncertain SunoAPI");
    harness.input("#audioServiceCallback", callbackUrl);
    harness.input("#audioServiceApiKey", "fixture-unknown-suno");
    harness.failNextCommand("Settings save outcome unknown.", undefined, { commandOutcome: "unknown", state: {
      ...state, integrationConnections: { revision: "2", connections: [
        integrationConnectionView({ ...sunoService, name: "Keep uncertain SunoAPI", callbackUrl }),
        integrationConnectionView(musicService),
      ] },
    } });
    harness.click("#saveAudioServiceButton");
    await harness.settle();
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceName")!.value, "Keep uncertain SunoAPI");
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceCallback")!.value, callbackUrl);
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceModel")!.value, "V4_5ALL");
    assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceApiKey")!.value, "");
    assert.equal(harness.document.querySelector<HTMLElement>("#audioServiceConflict")!.hidden, false);
    assert.equal(harness.document.querySelector<HTMLButtonElement>("#saveAudioServiceButton")!.disabled, true);
    assert.doesNotMatch(JSON.stringify(harness.readBootstrappedClientStateReference()), /fixture-unknown-suno/);
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("audio wire projections reject callback and model fields without their provider consumer", async () => {
  const state = audioState([service, musicService]);
  const harness = await createDialogHarness(state);
  const { callbackUrl: _callbackUrl, ...sunoWithoutCallback } = sunoService;
  try {
    harness.holdNextSend();
    harness.input("#prompt", "Read the set");
    harness.click("#sendButton");
    await harness.settle();
    for (const invalid of [{ ...service, modelId: "unused" }, { ...musicService, modelId: "m".repeat(129) },
      ...[service, musicService].map((value) => ({ ...value, callbackUrl: sunoService.callbackUrl })),
      { ...musicService, baseUrl: sunoService.baseUrl },
      { ...sunoService, baseUrl: "http://remote.example.com/music" },
      sunoWithoutCallback, { ...sunoService, callbackUrl: "https://127.1/callback#fragment" }]) {
      const invalidView = integrationConnectionView(invalid);
      harness.emitServerEvent(broadcast(state, { revision: "2", connections: [invalidView] }));
      harness.emitServerEvent({ type: "done", sendId: harness.sendIds[0], sessionId: state.activeSessionId,
        state: { ...state, integrationConnections: { revision: "2", connections: [invalidView] } } });
      await harness.settle();
      assert.equal(harness.document.querySelector<HTMLInputElement>("#audioServiceName")!.value, service.name);
      assert.match(harness.document.querySelector("#sendButton")!.textContent!, /Stop/);
    }
    harness.releaseHeldSend();
    await harness.settle();
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("user-selected callback URLs with local hosts, ports and queries share storage and DOM validation", async () => {
  const harness = await createDialogHarness(audioState([sunoService]));
  try {
    for (const callbackUrl of ["https://hooks.example.com/%E9%9F%B3", "http://localhost:8787/cb?token=fixture",
      "https://127.0.0.1:9443/cb?stage=done", "https://hooks.example.com/" + "a".repeat(2022)]) {
      assert.equal(isAudioServiceCallbackUrl(callbackUrl), true, callbackUrl);
      harness.input("#audioServiceCallback", callbackUrl);
      harness.click("#saveAudioServiceButton");
      await harness.settle();
      const patch = audioCommands(harness).at(-1)!.integrationConnections;
      if (patch.action !== "upsert") throw new Error("Expected upsert");
      assert.equal(patch.connection.configuration.callbackUrl, callbackUrl);
      assert.equal(harness.document.querySelector<HTMLButtonElement>("#saveAudioServiceButton")!.disabled, true);
    }
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("SunoAPI music job snapshots enforce operation, output roles and asset ownership", async () => {
  const state = audioState([sunoService]);
  const base = job(state.activeSessionId);
  const valid = { ...base, provider: sunoService.provider, serviceId: sunoService.id,
    operation: "generate_music" as const, stems: [], outputs: ["music", "music_alternative"].map((role, i) => ({
      ...base.outputs[0]!, id: "take-" + i, role: role as "music" | "music_alternative", origin: { kind: "generated" as const },
    })) };
  const harness = await createDialogHarness(state);
  try {
    harness.holdNextSend();
    harness.input("#prompt", "Generate music");
    harness.click("#sendButton");
    await harness.settle();
    for (const audioJob of [{ ...valid, operation: "generate_sound_effect" },
      { ...valid, provider: "lalal" }, { ...valid, provider: "elevenlabs" },
      ...[{ role: "sound_effect" }, { role: "vocals" }, { origin: { kind: "attachment" } },
        { sessionId: "foreign" }, { jobId: "foreign" }].map((fields) => ({ ...valid, outputs: [{ ...valid.outputs[0], ...fields }] }))]) {
      harness.emitServerEvent({ type: "done", sendId: harness.sendIds[0], sessionId: state.activeSessionId,
        state: { ...state, audioJobs: [audioJob] } });
      await harness.settle();
      assert.equal(harness.document.querySelector("#audioJobs audio"), null);
      assert.match(harness.document.querySelector("#sendButton")!.textContent!, /Stop/);
    }
    harness.setServerState({ ...state, audioJobs: [valid] });
    harness.releaseHeldSend();
    await harness.settle();
    assert.equal(harness.document.querySelectorAll("#audioJobs audio").length, 2);
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("SunoAPI parameter forms require a separate style and enforce their connection model's code-point limit", async () => {
  const connections = [
    { ...sunoService, id: "suno-v4", name: "Suno V4", modelId: "V4" },
    { ...sunoService, id: "suno-v6", name: "Suno V6", modelId: "V6" },
  ];
  const state = audioState(connections);
  state.openSettingsOnLoad = false;
  const groups = audioParameterGroups({
    services: connections.map(({ id, name, provider, modelId }) => ({ id, name, provider, modelId, pluginId: builtInAudioPluginId(provider) })),
    hasJobs: false, identity: id => id,
  }).map(group => ({ ...group, tools: group.tools.map(tool => ({ ...tool, description: tool.description.slice(0, 512) })) }));
  state.sessionToolCatalog = { sessionId: state.activeSessionId, loadedAt: "2026-12-02T00:00:00.000Z",
    modelToolsSupported: false, truncated: false, groups, issues: [] };
  const harness = await createDialogHarness(state, undefined, { toolCatalogResponse: async snapshot => ({
    ...snapshot, sessionToolCatalog: { ...state.sessionToolCatalog!, sessionId: snapshot.activeSessionId },
  }) });
  try {
    harness.click("#sessionInspectorScope");
    harness.click("#toolsTab");
    for (const [index, connection] of connections.entries()) {
      const maximum = connection.modelId === "V4" ? 200 : 1000;
      const group = `.tool-group[data-connection-id="${connection.id}"]`;
      const entry = group + ' [data-tool-key$=":builtin_sunoapi_generate_music"]';
      const style = '.audio-parameter-dialog [name="style"]';
      const prompt = '.audio-parameter-dialog textarea[name="prompt"]';
      const run = '.audio-parameter-dialog button[type="submit"]';
      harness.click(group + " > summary");
      harness.click(entry + " > summary");
      harness.click(entry + " .audio-open-panel");
      const description = "An original piano piece\nPlay softly throughout.";
      harness.input(prompt, " \t\n\u00a0");
      harness.input(style, "Ambient");
      harness.click(run);
      assert.equal(commandCalls(harness).length, index);
      assert.equal(harness.document.querySelector<HTMLTextAreaElement>(prompt)!.validity.customError, true);
      harness.input(prompt, description);
      harness.input(style, " \u00a0");
      harness.click(run);
      assert.equal(commandCalls(harness).length, index);
      assert.equal(harness.document.querySelector<HTMLInputElement>(style)!.validity.customError, true);
      harness.input(style, "🎵".repeat(maximum + 1));
      harness.click(run);
      assert.equal(commandCalls(harness).length, index);
      assert.equal(harness.document.querySelector<HTMLInputElement>(style)!.validity.customError, true);
      const acceptedStyle = connection.modelId === "V4" ? "🎵".repeat(maximum) : "\n" + "🎵".repeat(maximum - 1);
      harness.input(style, acceptedStyle);
      harness.click(run);
      await harness.settle();
      const command = commandCalls(harness).at(-1)!.body as {
        toolName: string; arguments: { connectionId: string; prompt: string; style: string; instrumental: boolean };
      };
      assert.equal(command.toolName, "builtin_sunoapi_generate_music");
      assert.equal(command.arguments.connectionId, connection.id);
      assert.equal(command.arguments.prompt, description);
      assert.equal(command.arguments.style, acceptedStyle);
    }
    assert.equal(commandCalls(harness).length, 2);
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});
