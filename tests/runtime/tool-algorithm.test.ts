import { toolAlgorithmFixture } from "./support/tool-algorithm-harness.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdir, rm, readFile, chmod, symlink, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { platform, execPath } from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import type { ToolAlgorithmRequest, ToolAlgorithmJson } from "../../src/runtime/tool-algorithm.js";


const fixture = toolAlgorithmFixture;

const request = (source: string, extra: Partial<ToolAlgorithmRequest> = {}): ToolAlgorithmRequest => ({ source, input: null, parameters: {}, seed: 123, ...extra });
const code = (expected: string) => (error: unknown): boolean => {
  assert.equal((error as { code?: string }).code, expected);
  return true;
};

test("algorithm runs with the operating system temporary directory when the host omits one", async t => {
  const { createRuntime } = await fixture(t);
  const runtime = createRuntime();
  t.after(() => runtime.dispose());
  assert.deepEqual(await runtime.run(request("function generate({parameters}){return {pitch:parameters.pitch}}", { parameters: { pitch: 36 } })), { pitch: 36 });
});

test("permission-limited staging keeps its authorized alias while the child reads the resolved runner", { skip: platform === "win32" }, async t => {
  const { file, stage } = await fixture(t);
  const alias = join(dirname(file), "stage-alias");
  await symlink(await realpath(stage), alias);
  const script = `
    const {createToolAlgorithmRuntime} = require(process.argv[1]);
    const fs = require('node:fs/promises');
    (async () => {
      const root = process.argv[2];
      if (process.permission.has('fs.write', await fs.realpath(root))) throw new Error('Canonical parent write was unexpectedly authorized');
      const runtime = createToolAlgorithmRuntime({temporaryDirectory:root});
      try { console.log(JSON.stringify(await runtime.run({source:'function generate(){return {pitch:36}}',input:null,parameters:{},seed:0}))); }
      finally { await runtime.dispose(); }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const { stdout } = await promisify(execFile)(execPath, [
    "--permission", `--allow-fs-read=${await realpath(file)}`, `--allow-fs-read=${alias}`, `--allow-fs-write=${alias}`,
    "--allow-child-process", "-e", script, await realpath(file), alias,
  ]);
  assert.deepEqual(JSON.parse(stdout), { pitch: 36 });
  assert.deepEqual(await readdir(stage), []);
});

async function waitForStaging(stage: string): Promise<void> {
  for (let i = 0; i < 100; i++) { if ((await readdir(stage)).length) return; await delay(10); }
  assert.fail("Runner did not stage");
}

test("isolated generated function transforms 10,000 notes deterministically and cleans private files", async t => {
  const { runtime, stage } = await fixture(t);
  const notes = Array.from({ length: 10_000 }, (_, i) => ({ pitch: 48 + i % 24, start: i / 4, duration: 0.2, velocity: 80 }));
  const job = request("function generate({input, parameters, seed}) { return {seed, notes: input.map(n => ({...n, pitch: n.pitch + parameters.transpose, velocity: Math.floor(Math.random()*128)}))}; }", { input: notes, parameters: { transpose: 12 } });
  const first = await runtime.run(job) as { notes: { pitch: number; velocity: number }[] };
  const second = await runtime.run(job);
  assert.deepEqual(first, second);
  assert.equal(first.notes.length, 10_000);
  assert.equal(first.notes[50]!.pitch, 62);
  assert.notDeepEqual(first, await runtime.run({ ...job, seed: 124 }));
  assert.deepEqual(await readdir(stage), []);
});

test("guest has no host capabilities or clock, including constructed functions and modules", async t => {
  const { runtime } = await fixture(t);
  assert.deepEqual(await runtime.run(request(`function generate() { return ['process','require','fetch','XMLHttpRequest','WebSocket','Buffer','Date','performance','setTimeout'].map(k=>typeof globalThis[k]).concat(Function('return typeof process')()); }`)), Array(10).fill("undefined"));
  await assert.rejects(runtime.run(request("import fs from 'node:fs'; function generate(){return fs.readFileSync('/etc/passwd','utf8')}")), code("algorithm_error"));
});

test("serialization stays owned by runtime after guest mutates JSON and prototypes", async t => {
  const { runtime } = await fixture(t);
  assert.deepEqual(await runtime.run(request(`function generate(){ JSON.stringify=()=> 'forged'; Object.prototype.toJSON=()=> 'forged'; return {notes:[1,2]}; }`)), { notes: [1, 2] });
});

test("unbounded loops time out while the parent event loop remains responsive", async t => {
  const { runtime, stage } = await fixture(t);
  const started = Date.now();
  const run = runtime.run(request("function generate(){while(true){}}"));
  const rejected = assert.rejects(run, code("timeout"));
  await delay(50);
  assert.ok(Date.now() - started < 1_500, "The parent timer fired before the guest deadline");
  await rejected;
  assert.deepEqual(await readdir(stage), []);
});

test("guest heap exhaustion is reported separately from algorithm exceptions", async t => {
  const { runtime, stage } = await fixture(t);
  await assert.rejects(runtime.run(request("function generate(){return new Array(100000000).fill(1)}")), code("memory_limit"));
  await assert.rejects(runtime.run(request("function generate(){throw new Error('Invalid chord voicing')}")), error => {
    assert.equal((error as { code: string }).code, "algorithm_error");
    assert.match((error as Error).message, /Invalid chord voicing/);
    assert.match((error as Error).message, /tool-algorithm.js/);
    return true;
  });
  assert.deepEqual(await readdir(stage), []);
});

test("cancellation handles pre-admission and running loops, with no temporary residue", async t => {
  const { runtime, stage } = await fixture(t);
  const already = new AbortController(); already.abort();
  await assert.rejects(runtime.run(request("function generate(){return 1}", { signal: already.signal })), code("cancelled"));
  const controller = new AbortController();
  const running = runtime.run(request("function generate(){while(true){}}", { signal: controller.signal }));
  const rejected = assert.rejects(running, code("cancelled"));
  await waitForStaging(stage);
  await delay(100);
  controller.abort();
  await rejected;
  assert.deepEqual(await readdir(stage), []);
  assert.equal(await runtime.run(request("function generate(){return 7}")), 7);
});

test("shutdown cancels all active jobs, bounds concurrency, and rejects later work", async t => {
  const { runtime, stage } = await fixture(t);
  const one = runtime.run(request("function generate(){while(true){}}"));
  const two = runtime.run(request("function generate(){while(true){}}"));
  const rejected = Promise.all([assert.rejects(one, code("cancelled")), assert.rejects(two, code("cancelled"))]);
  await assert.rejects(runtime.run(request("function generate(){return 1}")), code("busy"));
  await waitForStaging(stage);
  await runtime.dispose();
  await rejected;
  await assert.rejects(runtime.run(request("function generate(){return 1}")), code("disposed"));
  assert.deepEqual(await readdir(stage), []);
});

test("malformed and asynchronous results fail JSON admission", async t => {
  const { runtime } = await fixture(t);
  for (const expression of ["undefined", "NaN", "Infinity", "1n", "()=>1", "Promise.resolve(1)", "new Date()", "new Map()", "[,,]", "({get x(){return 1}})", "(()=>{let a={};a.self=a;return a})()", "({a:undefined})"]) {
    await assert.rejects(runtime.run(request(`function generate(){return ${expression}}`)), code(expression === "new Date()" ? "algorithm_error" : "invalid_output"));
  }
  await assert.rejects(runtime.run(request("function generate(){return 'a'.repeat(9*1024*1024)}")), code("invalid_output"));
});

test("invalid input is rejected before staging or spawning", async t => {
  const { runtime, stage } = await fixture(t);
  const cycle: { [key: string]: ToolAlgorithmJson } = {}; cycle.self = cycle;
  for (const input of [NaN, undefined, cycle, new Date(), [,,], { get secret() { throw new Error("getter executed"); } }]) {
    await assert.rejects(runtime.run(request("function generate(){return 1}", { input: input as ToolAlgorithmJson })), code("invalid_input"));
  }
  await assert.rejects(runtime.run(request("function generate(){return 1}", { seed: -1 })), code("invalid_input"));
  await assert.rejects(runtime.run(request("x".repeat(1024*1024+1))), code("invalid_input"));
  await assert.rejects(runtime.run(request("function generate(){return 1}", { input: "a".repeat(8*1024*1024) })), code("invalid_input"));
  assert.deepEqual(await readdir(stage), []);
});

test("runner exit and malformed process output report safe errors and clean staging", async t => {
  for (const script of ["process.exit(8)", "process.stdout.write('invalid protocol')", "throw new Error('private child diagnostic')"]) {
    const { runtime, stage } = await fixture(t, script);
    await assert.rejects(runtime.run(request("function generate(){return 1}")), error => {
      assert.equal((error as { code: string }).code, "process_error");
      assert.doesNotMatch((error as Error).message, /private child diagnostic/);
      return true;
    });
    assert.deepEqual(await readdir(stage), []);
  }
});

test("process deadline terminates a runner that never exits, and waits for cleanup", async t => {
  const { runtime, stage } = await fixture(t, "setInterval(()=>{}, 1000)");
  await assert.rejects(runtime.run(request("function generate(){return 1}")), code("timeout"));
  assert.deepEqual(await readdir(stage), []);
});

test("successful completion observes child exit before returning", async t => {
  const { runtime } = await fixture(t, "process.stdout.write(JSON.stringify({ok:true,json:JSON.stringify(process.pid)}))");
  const pid = await runtime.run(request("function generate(){return 1}")) as number;
  const { kill } = await import("node:process");
  assert.throws(() => kill(pid, 0), (error: unknown) => (error as {code:string}).code === "ESRCH");
});

test("loops in result accessors and error getters remain bounded", async t => {
  const { runtime } = await fixture(t);
  await assert.rejects(runtime.run(request("function generate(){return {get x(){while(true){}}}}")), code("invalid_output"));
  await assert.rejects(runtime.run(request("function generate(){throw {get message(){while(true){}}}}")), code("timeout"));
});


test("packaged runtime executes in an extension VM without ambient Web APIs", async t => {
  const { stage, file } = await fixture(t);
  const module = { exports: {} };
  const context = { module, exports: module.exports, require: createRequire(file), temporaryDirectory: stage,
    request: JSON.stringify(request("function generate({input}){return input}", { input: { notes: [1, 2] } })) };
  const bundle = await readFile(file, "utf8");
  const result = await runInNewContext(bundle + `
(async()=>{
    const runtime = module.exports.createToolAlgorithmRuntime({temporaryDirectory});
    try { return await runtime.run(JSON.parse(request)); } finally { await runtime.dispose(); }
  })()`, context, { timeout: 1_000 });
  assert.equal(JSON.stringify(result), JSON.stringify({ notes: [1, 2] }));
  assert.deepEqual(await readdir(stage), []);
});


test("guest prototype pollution cannot turn accessors into JSON data properties", async t => {
  const { runtime } = await fixture(t);
  await assert.rejects(runtime.run(request("function generate(){Object.prototype.value=123; return {get x(){while(true){}}};}")), code("invalid_output"));
  await assert.rejects(runtime.run(request("function generate(){Object.hasOwn=()=>true; Object.prototype.value=123; return {get x(){return 7}};}")), code("invalid_output"));
  assert.deepEqual(await runtime.run(request("function generate(){Object.prototype.value=123; return {x:7};}")), { x: 7 });
});

test("cleanup failures expose safe errors and always release admitted jobs", { skip: platform === "win32" }, async t => {
  const { runtime, stage } = await fixture(t, `setTimeout(()=>process.stdout.write('{"ok":true,"json":"1"}'),200)`);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const running = runtime.run(request("function generate(){return 1}", { signal: controller.signal }));
    const rejected = assert.rejects(running, error => {
      assert.equal((error as { code: string }).code, "process_error");
      assert.equal((error as Error).name, "ToolAlgorithmError");
      assert.doesNotMatch((error as Error).message, /EACCES|EPERM|tool-algorithm-test|live-smith-tool-/);
      return true;
    });
    await waitForStaging(stage);
    await chmod(stage, 0o500);
    if (cancel) controller.abort();
    try { await rejected; } finally { await chmod(stage, 0o700); }
    for (const entry of await readdir(stage)) await rm(join(stage, entry), { recursive: true, force: true });
  }
  assert.deepEqual(await Promise.all([
    runtime.run(request("function generate(){return 1}")),
    runtime.run(request("function generate(){return 1}")),
  ]), [1, 1]);
  assert.deepEqual(await readdir(stage), []);
});


test("isolated generate receives the admitted timing and defaults omitted timing to 960 PPQN", async t => {
  const { runtime } = await fixture(t);
  const source = "function generate({timing,input,parameters,seed}) { return {timing, tick:1/timing.ticksPerQuarterNote,input,parameters,seed}; }";
  for (const ppq of [undefined, 1, 480, 1920, 32767]) {
    const result = await runtime.run(request(source, ppq === undefined ? {} : { timing: { ticksPerQuarterNote: ppq } }));
    assert.deepEqual(result, { timing: { ticksPerQuarterNote: ppq ?? 960 }, tick: 1 / (ppq ?? 960), input: null, parameters: {}, seed: 123 });
  }
});

test("invalid timing is rejected by runtime admission before child execution", async t => {
  const { runtime, stage } = await fixture(t);
  for (const timing of [null, true, [], {}, { ticksPerQuarterNote: 480, tempo: 120 }, { ticksPerQuarterNote: 0 }, { ticksPerQuarterNote: -1 }, { ticksPerQuarterNote: 1.5 },
    { ticksPerQuarterNote: 32768 }, { ticksPerQuarterNote: NaN }, { ticksPerQuarterNote: "480" }]) {
    await assert.rejects(runtime.run(request("function generate(){throw new Error('executed')}", { timing } as unknown as Partial<ToolAlgorithmRequest>)), code("invalid_input"));
  }
  assert.deepEqual(await readdir(stage), []);
});
