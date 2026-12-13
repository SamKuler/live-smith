import assert from "node:assert/strict";
import test from "node:test";
import { Scene } from "@ableton-extensions/sdk";
import { validateAgentPlan } from "../../src/agent/actions.js";
import { assertEditScopesAllow, EditScopeDeniedError, type EditScope } from "../../src/agent/edit-scopes.js";
import { bindAgentPlanTargets, liveActionIdentityKeys } from "../../src/live/action-bindings.js";
import { requiredEditScopesForAction } from "../../src/live/action-permissions.js";
import { AgentPlanExecutionError, executeAgentPlanWithProgress, type SceneCreationHooks } from "../../src/live/executor.js";
import { midiPreviewFixture } from "./support/action-preview.test-harness.js";

const plan = validateAgentPlan({ message: "Append a Scene", actions: [{ type: "create_scene", name: "Verse" }] });

function sceneHost() {
  const { context } = midiPreviewFixture();
  const song = context.application.song;
  const controller = new AbortController();
  const steps: string[] = [];
  let name = "Untitled";
  const scene: Scene<"1.0.0"> = Object.defineProperties(Object.create(Scene.prototype), {
    handle: { value: { id: 91n } },
    name: {
      configurable: true,
      get: () => name,
      set: (value: string) => { steps.push("name"); name = value; },
    },
  });
  song.createScene = async (index) => {
    steps.push(`create:${index}`);
    song.scenes.push(scene);
    return scene;
  };
  let allowed: EditScope[] = ["structure"];
  const bindings = bindAgentPlanTargets(context, plan);
  const hooks: SceneCreationHooks = {
    async before() { steps.push("reserved"); },
    started() { steps.push("started"); },
    async created(returned) {
      assert.equal(returned, scene);
      steps.push(`received:${returned.handle.id}`);
    },
  };
  function run() {
    return executeAgentPlanWithProgress(context, plan, {}, controller.signal, bindings, (index, action) => {
      assertEditScopesAllow(requiredEditScopesForAction(context, action, index, bindings), allowed);
    }, undefined, undefined, undefined, hooks);
  }
  return { song, scene, controller, steps, hooks, run, revoke: () => { allowed = []; } };
}

function failure(created: boolean, cause: Error | typeof EditScopeDeniedError) {
  return (error: unknown) => {
    assert.ok(error instanceof AgentPlanExecutionError);
    if (cause instanceof Error) assert.equal(error.cause, cause);
    else assert.ok(error.cause instanceof cause);
    assert.equal(error.failedAction, plan.actions[0]);
    assert.equal(error.completedActionCount, 0);
    assert.equal(error.completedMutationCount, created ? 1 : 0);
    assert.deepEqual(error.completedActionKeys, created ? [liveActionIdentityKeys(plan.actions[0]!)] : []);
    return true;
  };
}

test("Scene creation starts the SDK call synchronously and awaits returned identity storage before naming", async () => {
  const host = sceneHost();
  host.hooks.started = () => {
    host.steps.push("started");
    queueMicrotask(() => host.steps.push("next turn"));
  };
  host.hooks.created = async (returned) => {
    assert.equal(returned, host.scene);
    await Promise.resolve();
    host.steps.push(`stored:${returned.handle.id}`);
  };
  const outcome = await host.run();
  assert.deepEqual(host.steps, ["reserved", "started", "create:-1", "next turn", "stored:91", "name"]);
  assert.equal(host.scene.name, "Verse");
  assert.equal(outcome.mutationCount, 1);
});

test("Scene creation stops before the SDK call if cancelled or Structure scope is revoked during reservation", async () => {
  for (const cancel of [false, true]) {
    const host = sceneHost();
    const stopped = new Error("Cancelled");
    host.hooks.before = async () => {
      await Promise.resolve();
      if (cancel) host.controller.abort(stopped);
      else host.revoke();
    };
    await assert.rejects(host.run(), failure(false, cancel ? stopped : EditScopeDeniedError));
    assert.deepEqual(host.steps, []);
    assert.equal(host.song.scenes.length, 0);
  }
});

test("a rejected Scene call stays started without a confirmed creation", async () => {
  const host = sceneHost();
  const lost = new Error("Lost SDK reply");
  host.song.createScene = async () => { host.steps.push("create"); throw lost; };
  await assert.rejects(host.run(), failure(false, lost));
  assert.deepEqual(host.steps, ["reserved", "started", "create"]);
});

test("cancellation during Scene creation retains returned identity and blocks naming", async () => {
  const host = sceneHost();
  const stopped = new Error("Cancelled");
  const create = host.song.createScene;
  host.song.createScene = async (index) => {
    const scene = await create(index);
    host.controller.abort(stopped);
    return scene;
  };
  await assert.rejects(host.run(), failure(true, stopped));
  assert.deepEqual(host.steps, ["reserved", "started", "create:-1", "received:91"]);
  assert.equal(host.song.scenes[0]?.name, "Untitled");
});

test("Scene creation remains partial if identity storage, Structure scope or the name setter fails", async () => {
  for (const stage of ["storage", "scope", "name"]) {
    const host = sceneHost();
    const rejected = new Error("Write rejected");
    const created = host.hooks.created;
    host.hooks.created = async (scene) => {
      await created(scene);
      if (stage === "storage") throw rejected;
      if (stage === "scope") host.revoke();
    };
    if (stage === "name") Object.defineProperty(host.scene, "name", { set() { throw rejected; } });
    await assert.rejects(host.run(), failure(true, stage === "scope" ? EditScopeDeniedError : rejected));
    assert.deepEqual(host.steps, ["reserved", "started", "create:-1", "received:91"]);
    assert.equal(host.song.scenes[0]?.name, "Untitled");
  }
});
