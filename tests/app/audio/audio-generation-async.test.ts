import { createHash } from "node:crypto";
import { formatUiMessage } from "../../../src/i18n/ui-message.js";
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { sunoApiPlugin } from "../../../src/plugins/builtins/sunoapi.js";
import { builtInAudioHostRuntime } from "../../../src/app/plugins/built-in-plugin-runtime.js";
import { resolveIntegrationConnection } from "../../../src/app/plugins/integration-connections.js";
import { loadAgentSettings } from "../../../src/storage/settings.js";
import { writeStoredJson } from "../../../src/storage/sqlite.js";
import { createSession } from "../../../src/storage/sessions.js";
import { listAudioJobs, loadAudioJob, updateAudioJob } from "../../../src/storage/audio-jobs.js";
import { waveBytes, overwriteJson } from "../../storage/support/audio-storage-test-helpers.js";
import { generateAudio } from "../../../src/app/audio/audio-generation.js";
import { audioJobViews, resumeAudioJob } from "../../../src/app/audio/audio-processing.js";
import { saveIntegrationConnection } from "../plugins/support/integration-connection-test-helpers.js";

async function harness(t: { after(fn: () => Promise<void>): void }) {
  const directory = await fs.mkdtemp("/private/tmp/live-smith-suno-jobs-");
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const session = await createSession(directory, { title: "Suno", projectKey: "project", scope: { kind: "selection", identity: "selection", label: "Audio" } });
  const apiKey = "fixture-third-party-key";
  const callbackUrl = "https://hooks.example.com/suno";
  const baseUrl = "https://audio.example.com/suno";
  const connection = {
    id: "suno-connection", name: "SunoAPI fixture", provider: "sunoapi" as const,
    enabled: true, apiKey, callbackUrl, baseUrl,
  };
  await saveIntegrationConnection(directory, "0", connection);
  const controller = new AbortController();
  const calls: Array<{ url: string; method: string }> = [];
  let inspectCount = 0;
  const mode = { failSecond: false, failFirst: false, inspectOffline: false, onlyOne: false, stopAfterReceipt: false,
    replaceFirstId: false, reverseOrder: false, renewUrls: false };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (method === "POST") {
      assert.equal(url, `${baseUrl}/api/v1/generate`);
      const body = JSON.parse(String(init?.body));
      assert.equal(body.callBackUrl, callbackUrl);
      assert.equal(body.customMode, false);
      assert.equal(body.prompt, "Original piano idea");
      assert.equal(body.style, "Intimate piano");
      if (mode.stopAfterReceipt) controller.abort(new Error("stopped"));
      return Response.json({ code: 200, msg: "success", data: { taskId: "task-one" } });
    }
    if (url.includes("/record-info?")) {
      if (mode.inspectOffline) return new Response("offline", { status: 503 });
      assert.equal(url, `${baseUrl}/api/v1/generate/record-info?taskId=task-one`);
      inspectCount++;
      if (inspectCount === 1) return Response.json({ code: 200, msg: "success", data: { taskId: "task-one", status: "PENDING", response: null } });
      const tracks = [
          ...(mode.onlyOne ? [] : [{ id: "track-b", audio_url: "https://file.aiquickdraw.com/second.wav" }]),
          { id: mode.replaceFirstId ? "track-c" : "track-a", audio_url: "https://file.aiquickdraw.com/first.wav" },
      ].map((track) => ({ ...track, audio_url: track.audio_url + (mode.renewUrls ? "?version=renewed" : "") }));
      return Response.json({ code: 200, msg: "success", data: { taskId: "task-one", status: "SUCCESS", response: {
        taskId: "task-one", sunoData: mode.reverseOrder ? tracks.reverse() : tracks,
      } } });
    }
    assert.equal(new Headers(init?.headers).has("Authorization"), false);
    if (url.includes("/first.wav") && mode.failFirst) return new Response("offline", { status: 503 });
    if (url.includes("/second.wav") && mode.failSecond) return new Response("offline", { status: 503 });
    return new Response(waveBytes().slice().buffer, { headers: { "content-type": "audio/wav" } });
  };
  const saved = await resolveIntegrationConnection(directory, connection.id, "generate_music");
  const generationAdapter = sunoApiPlugin.createGenerationAdapter!(saved, builtInAudioHostRuntime(directory, { fetchImpl }), false);
  const context = { storageDirectory: directory, sessionId: session.id, signal: controller.signal,
    generationAdapter, wait: async () => {} };
  return { directory, session, controller, context, calls, mode, connection };
}

test("Suno task results retain partial audio and Resume downloads only the missing variant", async (t) => {
  const h = await harness(t);
  h.mode.failSecond = true;
  const first = await generateAudio(h.context, "suno-connection", { operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true });
  assert.equal(first.status, "partial");
  assert.equal(first.provider, "sunoapi"); assert.equal(first.remoteTaskId, "task-one");
  assert.deepEqual(first.outputAssets.map((asset) => asset.role), ["music"]);
  assert.equal((await audioJobViews(h.directory, h.session.id))[0]?.resumable, true);
  h.mode.failSecond = false;
  const completed = await resumeAudioJob(h.context, first.id);
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.outputAssets.map((asset) => asset.role), ["music", "music_alternative"]);
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(h.calls.filter((call) => call.url.endsWith("first.wav")).length, 1);
  assert.doesNotMatch(JSON.stringify(await audioJobViews(h.directory, h.session.id)), /fixture-third-party|hooks\.example|file\.aiquickdraw|task-one/);
});

test("SunoAPI Resume keeps task IDs bound to the original normalized address even with the same key", async t => {
  const h = await harness(t);
  h.mode.failSecond = true;
  const first = await generateAudio(h.context, h.connection.id, {
    operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true,
  });
  assert.equal(first.status, "partial");
  const before = h.calls.length;
  async function changeAddress(baseUrl: string) {
    const settings = await loadAgentSettings(h.directory);
    await saveIntegrationConnection(h.directory, settings.integrationConnections!.revision, { ...h.connection, baseUrl });
  }
  await changeAddress("https://another.example.com/suno");
  await assert.rejects(resumeAudioJob(h.context, first.id), /service base URL and API key/);
  assert.equal(h.calls.length, before);
  assert.deepEqual((await loadAudioJob(h.directory, h.session.id, first.id)).outputAssets, first.outputAssets);

  await changeAddress("https://AUDIO.EXAMPLE.COM:443/suno///");
  h.mode.failSecond = false;
  assert.equal((await resumeAudioJob(h.context, first.id)).status, "completed");
  assert.equal(h.calls.filter(call => call.method === "POST").length, 1);
});

test("SunoAPI jobs saved without an address retain local audio and send no remote request", async t => {
  const h = await harness(t);
  h.mode.failSecond = true;
  const first = await generateAudio(h.context, h.connection.id, {
    operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true,
  });
  assert.equal(first.status, "partial");
  const settings = await loadAgentSettings(h.directory);
  const saved = settings.integrationConnections!.connections[0]!;
  delete saved.configuration!.baseUrl;
  await writeStoredJson(h.directory, path.join(h.directory, "live-smith-settings.json"), settings);
  assert.equal((await audioJobViews(h.directory, h.session.id))[0]!.resumable, true);

  const before = h.calls.length;
  const connectionFingerprint = createHash("sha256")
    .update(JSON.stringify(["sunoapi", h.connection.apiKey])).digest("hex");
  const jobPath = path.join(h.directory, "live-smith-audio", h.session.id, `${first.id}.job.json`);
  await overwriteJson(jobPath, { ...first, connectionFingerprint });
  const legacyRecovery = /original service address was never recorded.*saved in this Session/;
  await assert.rejects(resumeAudioJob(h.context, first.id), legacyRecovery);
  await overwriteJson(jobPath, first);
  await assert.rejects(resumeAudioJob(h.context, first.id), /service base URL and API key used to submit this job/);
  await overwriteJson(jobPath, { ...first, connectionFingerprint });
  await saveIntegrationConnection(h.directory, settings.integrationConnections!.revision, h.connection);
  await assert.rejects(resumeAudioJob(h.context, first.id), legacyRecovery);
  assert.equal(h.calls.length, before);
  const retained = await loadAudioJob(h.directory, h.session.id, first.id);
  assert.equal(retained.remoteTaskId, first.remoteTaskId);
  assert.deepEqual(retained.outputAssets, first.outputAssets);
});

test("Suno Resume rejects changed output identities before downloading and can recover when originals return", async (t) => {
  const h = await harness(t);
  h.mode.failFirst = true;
  const first = await generateAudio(h.context, "suno-connection", { operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true });
  assert.equal(first.status, "partial");
  const before = h.calls.filter((call) => call.url.includes("file.aiquickdraw.com")).length;
  h.mode.replaceFirstId = true;
  h.mode.failFirst = false;
  const rejected = await resumeAudioJob(h.context, first.id);
  assert.equal(rejected.status, "partial");
  assert.match(formatUiMessage(rejected.message!), /identity|identities/);
  assert.deepEqual(rejected.outputAssets, first.outputAssets);
  assert.equal(h.calls.filter((call) => call.url.includes("file.aiquickdraw.com")).length, before);
  h.mode.replaceFirstId = false;
  h.mode.reverseOrder = true;
  h.mode.renewUrls = true;
  const completed = await resumeAudioJob(h.context, first.id);
  assert.equal(completed.status, "completed");
  assert.equal(h.calls.filter((call) => call.url.includes("/second.wav")).length, 1);
  assert.ok(h.calls.some((call) => call.url.endsWith("/first.wav?version=renewed")));
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
  assert.doesNotMatch(JSON.stringify(await audioJobViews(h.directory, h.session.id)), /track-a|track-b|file\.aiquickdraw/);
});

for (const saved of ["none", "partial", "complete"] as const) {
  test(`historical role-only Suno record with ${saved} local results preserves safe recovery`, async (t) => {
    const h = await harness(t);
    h.mode.failFirst = saved !== "complete";
    h.mode.failSecond = saved === "none";
    const first = await generateAudio(h.context, "suno-connection", { operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true });
    const { expectedOutputs: _mapping, ...legacy } = first;
    await overwriteJson(path.join(h.directory, "live-smith-audio", h.session.id, `${first.id}.job.json`), {
      ...legacy, status: "collecting", expectedOutputRoles: ["music", "music_alternative"],
    });
    const before = h.calls.length;
    h.mode.failFirst = false; h.mode.failSecond = false;
    const recovered = await resumeAudioJob(h.context, first.id);
    if (saved === "partial") {
      assert.equal(recovered.status, "partial");
      assert.match(formatUiMessage(recovered.message!), /identity|identities/);
      assert.deepEqual(recovered.outputAssets, first.outputAssets);
      assert.ok(h.calls.slice(before).every((call) => !call.url.includes("file.aiquickdraw.com")));
    } else {
      assert.equal(recovered.status, "completed");
      if (saved === "complete") assert.equal(h.calls.length, before);
      else {
        const current = await loadAudioJob(h.directory, h.session.id, first.id);
        assert.deepEqual(current.expectedOutputs, [{ key: "track-a", role: "music" }, { key: "track-b", role: "music_alternative" }]);
        assert.equal(Object.hasOwn(current, "expectedOutputRoles"), false, "new mapping replaces the legacy representation");
      }
    }
    assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
  });
}

test("failure of the first variant never prevents saving a later available variant", async (t) => {
  const h = await harness(t);
  h.mode.failFirst = true;
  const partial = await generateAudio(h.context, "suno-connection", { operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true });
  assert.equal(partial.status, "partial");
  assert.deepEqual(partial.outputAssets.map((asset) => asset.role), ["music_alternative"]);
  assert.equal(h.calls.filter((call) => call.url.endsWith("second.wav")).length, 1);
  const resumed = await resumeAudioJob(h.context, partial.id);
  assert.equal(resumed.status, "partial");
  assert.equal(h.calls.filter((call) => call.url.endsWith("second.wav")).length, 1);
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
});

for (const onlyOne of [false, true]) {
  test(`all ${onlyOne ? "one" : "two"} saved async outputs recover locally when remote status is unavailable`, async (t) => {
    const h = await harness(t);
    h.mode.onlyOne = onlyOne;
    const first = await generateAudio(h.context, "suno-connection", { operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: true });
    assert.equal(first.status, "completed");
    await updateAudioJob(h.directory, h.session.id, first.id, { status: "collecting", outputAssets: [] });
    h.mode.inspectOffline = true;
    const before = h.calls.length;
    const recovered = await resumeAudioJob(h.context, first.id);
    assert.equal(recovered.status, "completed");
    assert.equal(recovered.outputAssets.length, onlyOne ? 1 : 2);
    assert.equal(h.calls.length, before, "no provider request is needed for an entirely saved result");
  });
}

test("Suno's accepted receipt survives Stop without claiming service-side cancellation", async (t) => {
  const h = await harness(t);
  h.mode.stopAfterReceipt = true;
  await assert.rejects(generateAudio(h.context, "suno-connection", { operation: "generate_music", prompt: "Original piano idea", style: "Intimate piano", instrumental: false }), /stopped/);
  const job = (await listAudioJobs(h.directory, h.session.id))[0]!;
  assert.equal(job.remoteTaskId, "task-one");
  assert.equal(job.status, "interrupted");
  assert.match(formatUiMessage(job.message!), /does not confirm service-side cancellation/);
  assert.equal(h.calls.length, 1);
  const completed = await resumeAudioJob({ ...h.context, signal: new AbortController().signal }, job.id);
  assert.equal(completed.status, "completed");
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
});
