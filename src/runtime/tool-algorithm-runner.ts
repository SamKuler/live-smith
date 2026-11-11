import { Buffer } from "node:buffer";
import process from "node:process";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant = require("@jitl/quickjs-singlefile-cjs-release-sync");
import { TOOL_ALGORITHM_LIMITS as limits, type ToolAlgorithmTiming } from "./tool-algorithm-contract.js";

// This program executes in a separate Node process. Only JSON and source text
// enter QuickJS; its context receives no native callbacks or module loader.
async function main(): Promise<void> {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > limits.inputBytes + limits.sourceBytes * 6 + 1024) throw new Error("input limit");
    chunks.push(chunk);
  }
  const job = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    source: string; input: unknown; parameters: unknown; seed: number; timing: ToolAlgorithmTiming;
  };
  const module = await newQuickJSWASMModuleFromVariant(variant.default);
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  const deadline = Date.now() + limits.executionMs;
  let interrupted = false;
  runtime.setInterruptHandler(() => {
    interrupted = Date.now() >= deadline;
    return interrupted;
  });
  const context = runtime.newContext();
  try {
    const data = context.newString(JSON.stringify({ input: job.input, parameters: job.parameters, seed: job.seed, timing: job.timing }));
    context.setProp(context.global, "__job", data);
    data.dispose();
    const setup = context.evalCode(`(() => {
      const job = JSON.parse(__job);
      delete globalThis.__job;
      delete globalThis.Date;
      const stringify = JSON.stringify;
      const ownKeys = Reflect.ownKeys;
      const hasOwn = Object.hasOwn;
      const descriptor = Object.getOwnPropertyDescriptor;
      const prototype = Object.getPrototypeOf;
      const objectPrototype = Object.prototype;
      const isArray = Array.isArray;
      const isFinite = Number.isFinite;
      let state = job.seed;
      Object.defineProperty(Math, 'random', { value: () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ state >>> 15, 1 | state);
        t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
      }, writable: false, configurable: false });
      function encode(value, parents, depth) {
        if (depth > ${limits.depth}) throw new TypeError('Result nesting exceeds the JSON depth limit.');
        if (value === null || typeof value === 'boolean' || typeof value === 'string') return stringify(value);
        if (typeof value === 'number' && isFinite(value)) return stringify(value);
        if (typeof value !== 'object' || value === null) throw new TypeError('Result must contain only JSON values.');
        for (let i = 0; i < parents.length; i++) if (parents[i] === value) throw new TypeError('Result contains a cycle.');
        const array = isArray(value);
        if (!array && prototype(value) !== objectPrototype && prototype(value) !== null) throw new TypeError('Result must contain plain JSON objects.');
        parents[parents.length] = value;
        let result = array ? '[' : '{';
        const keys = ownKeys(value);
        let count = 0;
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          if (array && key === 'length') continue;
          const property = descriptor(value, key);
          if (typeof key !== 'string' || !property || !property.enumerable || !hasOwn(property, 'value')) throw new TypeError('Result contains a non-JSON property.');
          if (array && key !== '' + count) throw new TypeError('Result arrays must be dense JSON arrays.');
          if (count++) result += ',';
          if (!array) result += stringify(key) + ':';
          result += encode(property.value, parents, depth + 1);
          if (result.length > ${limits.outputBytes}) throw new TypeError('Result exceeds the JSON output limit.');
        }
        if (array && count !== value.length) throw new TypeError('Result arrays must be dense JSON arrays.');
        parents.length--;
        return result + (array ? ']' : '}');
      }
      return (generate) => {
        const value = generate(job);
        try { return '{"ok":true,"json":' + stringify(encode(value, [], 0)) + '}'; }
        catch (error) { return '{"ok":false,"code":"invalid_output","message":"The algorithm result must be bounded, finite, acyclic JSON."}'; }
      };
    })()`, "tool-runtime.js");
    if (setup.error) { setup.error.dispose(); throw new Error("setup failed"); }
    const invoke = setup.value;
    try {
      const compiled = context.evalCode(`${job.source}\n;typeof generate === 'function' ? generate : (() => { throw new TypeError('Define synchronous generate({input, parameters, seed, timing}).'); })`, "tool-algorithm.js");
      if (compiled.error) {
        sendGuestError(compiled.error);
        compiled.error.dispose();
        return;
      }
      try {
        const result = context.callFunction(invoke, context.undefined, compiled.value);
        if (result.error) { sendGuestError(result.error); result.error.dispose(); return; }
        try {
          const response = context.getString(result.value);
          if (interrupted) { send({ ok: false, code: "timeout", message: "Algorithm execution exceeded the time limit." }); return; }
          if (Buffer.byteLength(response) > limits.outputBytes * 6 + 1024) {
            send({ ok: false, code: "invalid_output", message: "Algorithm result exceeds the output limit." }); return;
          }
          // Output has a second UTF-8 byte boundary, since QuickJS strings use UTF-16.
          const decoded = JSON.parse(response);
          if (decoded.ok && Buffer.byteLength(decoded.json) > limits.outputBytes) {
            send({ ok: false, code: "invalid_output", message: "Algorithm result exceeds the output limit." }); return;
          }
          process.stdout.write(response);
        } finally { result.value.dispose(); }
      } finally { compiled.value.dispose(); }
    } finally { invoke.dispose(); }

    function sendGuestError(error: import("quickjs-emscripten-core").QuickJSHandle): void {
      if (interrupted) { send({ ok: false, code: "timeout", message: "Algorithm execution exceeded the time limit." }); return; }
      // Dump stays inside the bounded VM and can only observe guest-owned data.
      const dumped = context.dump(error);
      const message = typeof dumped?.message === "string" ? dumped.message.slice(0, 1000) : "The algorithm threw an exception.";
      const stack = typeof dumped?.stack === "string" ? dumped.stack.slice(0, 2000) : "";
      send({ ok: false, code: interrupted ? "timeout" : /out of memory/i.test(message) ? "memory_limit" : "algorithm_error", message: message + (stack ? `\n${stack}` : "") });
    }
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

function send(value: unknown): void { process.stdout.write(JSON.stringify(value)); }
main().catch(() => {
  send({ ok: false, code: "process_error", message: "The isolated algorithm runner could not complete." });
  process.exitCode = 1;
});
