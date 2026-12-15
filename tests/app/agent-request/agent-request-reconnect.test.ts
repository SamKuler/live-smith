import { agentRequestContext } from "./support/agent-context.js";
import { formatUiMessage } from "../../../src/i18n/ui-message.js";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import type { ModelHostedWebSearch } from "../../../src/model/contracts.js";
import { ModelConnectionError } from "../../../src/model/connection-error.js";
import type { ModelTool } from "../../../src/model/provider.js";
import type { SavedProfile } from "../../../src/model/profile.js";
import { loadSessionEvents, type SessionEvent } from "../../../src/storage/events.js";
import { createSession } from "../../../src/storage/sessions.js";
import { handleAgentRequest } from "../../../src/app/agent-request.js";
import { runtimeProfileForSavedProfile } from "../../../src/app/model/model-request.js";
import { SteeringChannel } from "../../../src/app/chat/steering.js";
import { liveContextPresentationFixture } from "../context/support/live-context.test-harness.js";

const profile: SavedProfile = {
  id: "reconnect-profile",
  name: "Reconnect Provider",
  connection: {
    kind: "direct-api",
    apiFamily: "openai",
    apiMode: "responses",
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
  },
  defaultModel: "model-a",
  models: [{
    model: "model-a",
    parameters: {
      maxOutputTokens: 1_024,
      reasoning: { mode: "default" },
    },
    advanced: { hostedTools: { webSearch: true } },
  }],
};

test("agent request rebuilds only the current model turn while reconnecting", {
  timeout: 3_000,
}, async (t) => {
  const storageDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "live-smith-model-reconnect-"),
  );
  t.after(() => fs.rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, {
    title: "Reconnect",
    projectKey: "project-a",
    scope: { kind: "track", identity: "track-1", label: "Lead" },
  });
  const events: string[] = [];
  const published: SessionEvent[] = [];
  const requestInputs: object[] = [];
  const reconnectStates: Array<object | undefined> = [];
  const hostedAllowances: number[] = [];
  const acceptedUsage: unknown[] = [];
  let modelCalls = 0;

  const result = await handleAgentRequest(
    agentRequestContext({ environment: { storageDirectory } } as never),
    storageDirectory,
    {
      presentation: liveContextPresentationFixture("Lead"),
      summary: "Track: Lead",
      target: {},
      scope: { kind: "track", identity: "track-1", label: "Lead" },
    },
    "Recover this request",
    runtimeProfileForSavedProfile(profile),
    "project-a",
    session.id,
    {
      signal: new AbortController().signal,
      onDelta: (delta) => {
        events.push(`delta:${delta}`);
      },
      onReasoningUpdate: (update) => {
        events.push(update.type === "start"
          ? "reasoning:start"
          : update.type === "delta"
            ? `reasoning:${update.delta}`
            : `reasoning:replace:${update.content}`);
      },
      onAssistantReset: () => {
        events.push("reset");
      },
      onModelTurnAccepted: (usage) => {
        acceptedUsage.push(usage);
      },
      onProgress: (message) => {
        events.push(`progress:${formatUiMessage(message)}`);
      },
      onWebSearchUpdate: (update) => {
        events.push(`search:${update.id}`);
      },
      onSessionEvent: (event) => {
        published.push(event);
      },
      confirmActions: async () => true,
    },
    async (input) => {
      modelCalls += 1;
      requestInputs.push(input);
      reconnectStates.push(input.reconnectState);
      hostedAllowances.push(hostedWebSearchAllowance(input.tools));
      if (modelCalls === 1) {
        await input.onReasoning?.({ type: "start" });
        await input.onReasoning?.({ type: "delta", delta: "partial thought" });
        await input.onDelta("partial");
        await input.onHostedWebSearch?.(searchingWebSearch("search-before-drop"));
        throw new ModelConnectionError();
      }
      await input.onReasoning?.({ type: "start" });
      await input.onReasoning?.({ type: "delta", delta: "fresh thought" });
      await input.onDelta("fresh");
      return {
        reasoning: { content: "fresh thought" },
        content: "Recovered response.",
        toolCalls: [],
        contextUsage: { usedTokens: 640, contextWindowTokens: 16_000 },
      };
    },
  );

  assert.equal(result, "Recovered response.");
  assert.equal(modelCalls, 2);
  assert.notEqual(requestInputs[0], requestInputs[1]);
  assert.ok(reconnectStates[0]);
  assert.equal(reconnectStates[0], reconnectStates[1]);
  assert.deepEqual(hostedAllowances, [20, 19]);
  assert.deepEqual(acceptedUsage, [
    { usedTokens: 640, contextWindowTokens: 16_000 },
  ]);
  const resetIndex = events.indexOf("reset");
  const reconnectingIndex = events.indexOf(
    "progress:The model connection was interrupted. Reconnecting (1/5) in 500 ms…",
  );
  const reconnectedIndex = events.indexOf(
    "progress:Reconnected. Reading model response",
  );
  const freshDeltaIndex = events.indexOf("delta:fresh");
  assert.equal(resetIndex > events.indexOf("delta:partial"), true);
  assert.equal(reconnectingIndex > resetIndex, true);
  assert.equal(reconnectedIndex > reconnectingIndex, true);
  assert.equal(freshDeltaIndex > reconnectedIndex, true);
  assert.equal(events.indexOf("reasoning:fresh thought") > reconnectedIndex, true);
  assert.equal(
    events.slice(reconnectedIndex + 1).includes("progress:Reading model response"),
    false,
  );

  const storedEvents = await loadSessionEvents(storageDirectory, session.id);
  assert.equal(storedEvents.filter((event) => event.kind === "user").length, 1);
  assert.equal(storedEvents.filter((event) => event.kind === "assistant").length, 1);
  assert.equal(storedEvents.filter((event) => event.kind === "reasoning").length, 1);
  assert.equal(storedEvents.some((event) => event.kind === "error"), false);
  assert.equal(storedEvents.some((event) => event.kind === "web_search"), false);
  assert.equal(published.filter((event) => event.kind === "user").length, 1);
});

test("output-limit continuation retries preserve completed transient prefixes", {
  timeout: 3_000,
}, async (t) => {
  const storageDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "live-smith-continuation-reconnect-"),
  );
  t.after(() => fs.rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, {
    title: "Continuation reconnect",
    projectKey: "project-a",
    scope: { kind: "track", identity: "track-1", label: "Lead" },
  });
  const lifecycle: string[] = [];
  let modelCalls = 0;
  let streamed = "";

  const callbacks = {
    signal: new AbortController().signal,
    onDelta: (text: string) => { streamed += text; },
    onReasoningUpdate: () => {},
    onModelRequestStarted: () => {
      lifecycle.push("request-started");
    },
    onModelRequestRetry: () => {
      lifecycle.push("request-retry");
    },
    onAssistantReset: () => {
      lifecycle.push("full-reset");
    },
    onProgress: () => {},
    onSessionEvent: () => {},
    confirmActions: async () => true,
  };
  const result = await handleAgentRequest(
    agentRequestContext({ environment: { storageDirectory } } as never),
    storageDirectory,
    interaction(),
    "Continue through reconnect",
    runtimeProfileForSavedProfile(profile),
    "project-a",
    session.id,
    callbacks,
    async (input) => {
      modelCalls += 1;
      if (modelCalls === 1) {
        await input.onReasoning?.({ type: "delta", delta: "First thought" });
        await input.onDelta("<think>hidden</thi");
        return {
          reasoning: { content: "First thought" },
          content: "<think>hidden</thi",
          toolCalls: [],
          continuation: { reason: "output_limit" },
          providerState: { kind: "test-output-limit", attempt: 1 },
        };
      }
      if (modelCalls === 2) {
        await input.onReasoning?.({ type: "delta", delta: "Discarded thought" });
        await input.onDelta("discarded");
        throw new ModelConnectionError();
      }
      await input.onReasoning?.({ type: "delta", delta: "Final thought" });
      await input.onDelta("nk>First answer.");
      return {
        reasoning: { content: "Final thought" },
        content: "nk>First answer.",
        toolCalls: [],
      };
    },
    undefined,
    undefined,
    undefined,
    async () => {},
  );

  assert.equal(result, "First answer.");
  assert.equal(streamed, result);
  assert.equal(modelCalls, 3);
  assert.deepEqual(lifecycle, [
    "request-started",
    "request-started",
    "request-retry",
  ]);
  const storedEvents = await loadSessionEvents(storageDirectory, session.id);
  assert.deepEqual(
    storedEvents.filter((event) => event.kind === "reasoning")
      .map((event) => event.content),
    ["First thought\n\nFinal thought"],
  );
  assert.deepEqual(
    storedEvents.filter((event) => event.kind === "assistant")
      .map((event) => event.content),
    ["First answer."],
  );
});

test("steering during reconnect backoff cancels the retry and replans", {
  timeout: 3_000,
}, async (t) => {
  const storageDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "live-smith-reconnect-steering-"),
  );
  t.after(() => fs.rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, {
    title: "Reconnect steering",
    projectKey: "project-a",
    scope: { kind: "track", identity: "track-1", label: "Lead" },
  });
  const steering = new SteeringChannel();
  t.after(() => steering.close());
  const backoffStarted = deferred<AbortSignal>();
  const progress: string[] = [];
  const modelInputs: Parameters<
    NonNullable<Parameters<typeof handleAgentRequest>[8]>
  >[0][] = [];
  let assistantResets = 0;

  const request = handleAgentRequest(
    agentRequestContext({ environment: { storageDirectory } } as never),
    storageDirectory,
    interaction(),
    "Recover and inspect Lead",
    runtimeProfileForSavedProfile(profile),
    "project-a",
    session.id,
    {
      signal: new AbortController().signal,
      steering,
      steeringSendId: "send-reconnect-steering",
      onDelta: () => {},
      onAssistantReset: () => {
        assistantResets += 1;
      },
      onProgress: (message) => {
        progress.push(formatUiMessage(message));
      },
      onSessionEvent: () => {},
      confirmActions: async () => true,
    },
    async (input) => {
      modelInputs.push(input);
      if (modelInputs.length === 1) throw new ModelConnectionError();
      return { content: "Replanned response.", toolCalls: [] };
    },
    undefined,
    undefined,
    undefined,
    async (_delayMs, signal) => {
      backoffStarted.resolve(signal);
      await waitForAbort(signal);
      throw new Error("injected wait rejected after steering");
    },
  );

  const backoffSignal = await backoffStarted.promise;
  const submitted = steering.submit(
    "steer-during-backoff",
    "Inspect Rhythm instead.",
  );

  await submitted;
  assert.equal(await request, "Replanned response.");
  assert.equal(backoffSignal.aborted, true);
  assert.equal(modelInputs.length, 2);
  assert.ok(modelInputs[0]?.reconnectState);
  assert.ok(modelInputs[1]?.reconnectState);
  assert.notEqual(
    modelInputs[0].reconnectState,
    modelInputs[1].reconnectState,
  );
  assert.deepEqual(modelInputs[1]?.agentMessages.at(-1), {
    role: "user",
    content: "Inspect Rhythm instead.",
  });
  assert.equal(assistantResets, 2);
  assert.equal(
    progress.includes(
      "The model connection was interrupted. Reconnecting (1/5) in 500 ms…",
    ),
    true,
  );
  assert.equal(progress.includes("Replanning with new guidance"), true);
  const storedEvents = await loadSessionEvents(storageDirectory, session.id);
  assert.equal(storedEvents.some((event) => event.kind === "error"), false);
});

test("agent request exhausts five retries with one cause-preserving durable error", {
  timeout: 3_000,
}, async (t) => {
  const storageDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "live-smith-reconnect-exhausted-"),
  );
  t.after(() => fs.rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, {
    title: "Reconnect exhausted",
    projectKey: "project-a",
    scope: { kind: "track", identity: "track-1", label: "Lead" },
  });
  const published: SessionEvent[] = [];
  let modelRequests = 0;
  let assistantResets = 0;

  await assert.rejects(
    handleAgentRequest(
      agentRequestContext({ environment: { storageDirectory } } as never),
      storageDirectory,
      interaction(),
      "Keep trying",
      runtimeProfileForSavedProfile(profile),
      "project-a",
      session.id,
      {
        signal: new AbortController().signal,
        onDelta: () => {},
        onAssistantReset: () => {
          assistantResets += 1;
        },
        onProgress: () => {},
        onSessionEvent: (event) => {
          published.push(event);
        },
        confirmActions: async () => true,
      },
      async () => {
        modelRequests += 1;
        throw new ModelConnectionError();
      },
      undefined,
      undefined,
      undefined,
      async () => {},
    ),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "The model connection was interrupted. Reconnect limit reached after 5 attempts.",
  );

  assert.equal(modelRequests, 6);
  assert.equal(assistantResets, 5);
  const storedEvents = await loadSessionEvents(storageDirectory, session.id);
  const storedErrors = storedEvents.filter((event) => event.kind === "error");
  assert.equal(storedErrors.length, 1);
  assert.equal(
    storedErrors[0]?.content,
    "The model connection was interrupted. Reconnect limit reached after 5 attempts.",
  );
  assert.equal(published.filter((event) => event.kind === "error").length, 1);
});

function hostedWebSearchAllowance(tools: readonly ModelTool[]): number {
  return tools.find((tool) => tool.type === "hosted_web_search")?.maxUses ?? 0;
}

function searchingWebSearch(id: string): ModelHostedWebSearch {
  return {
    id,
    status: "searching",
    action: "search",
    queries: ["reconnect"],
    sources: [],
  };
}

function interaction() {
  return {
    presentation: liveContextPresentationFixture("Lead"),
    summary: "Track: Lead",
    target: {},
    scope: { kind: "track" as const, identity: "track-1", label: "Lead" },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((targetResolve) => {
    resolve = targetResolve;
  });
  return { promise, resolve };
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
