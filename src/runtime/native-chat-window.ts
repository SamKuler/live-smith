import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { release } from "node:os";
import process from "node:process";
import { URL } from "node:url";
import { isArtifactRef, artifactKey, type ArtifactRef } from "../agent/artifact-contracts.js";
import { isSafeStorageId } from "../storage/id.js";
import { createHostAbortController, throwIfAborted } from "./host.js";
import { stageNativeApp } from "./native-app.js";

declare const __LIVE_SMITH_NATIVE_CHAT_CAPSULE__: string;
export class NativeChatCancelledError extends Error {
  constructor() { super("Native chat opening was cancelled."); this.name = "NativeChatCancelledError"; }
}
export interface NativeDragFile { filePath: string; discard(): Promise<void> }
export interface NativeDragInput { sessionId: string; artifact: ArtifactRef }
export interface NativeChatWindow {
  close(): void;
  focus?(): void;
  readonly closed: Promise<void>;
}
export interface NativeChatHost {
  readonly supported: boolean;
  open(input: { url: string; title?: string; signal?: AbortSignal; authorizeArtifactClaim?(input: NativeDragInput, signal: AbortSignal): Promise<void> } & (
    | { role?: "chat" | "tool"; prepareArtifact(input: NativeDragInput, signal: AbortSignal): Promise<NativeDragFile> }
    | { role: "score"; prepareArtifact?(input: NativeDragInput, signal: AbortSignal): Promise<NativeDragFile> }
  )): Promise<NativeChatWindow>;
}
interface Options {
  platform?: NodeJS.Platform; osRelease?: string; capsule?: string;
  temporaryDirectory?: string;
  launch?: (executable: string) => ChildProcessWithoutNullStreams;
}
const failure = () => new Error("The separate window could not open. Try again or choose System browser in App Preferences.");
const requestId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,96}$/u.test(value);

export function createNativeChatHost(options: Options = {}): NativeChatHost {
  const capsule = options.capsule ?? (typeof __LIVE_SMITH_NATIVE_CHAT_CAPSULE__ === "string" ? __LIVE_SMITH_NATIVE_CHAT_CAPSULE__ : "");
  const supported = (options.platform ?? process.platform) === "darwin" && Number((options.osRelease ?? release()).split(".")[0]) >= 23 && Boolean(capsule);
  const launch = options.launch ?? (executable => spawn(executable, [], { env: {}, stdio: ["pipe", "pipe", "pipe"] }));
  return {
    supported,
    async open(input) {
      throwIfAborted(input.signal);
      if (!supported) throw new Error("Native chat requires macOS 14 or later. Choose Live dialog or System browser.");
      const url = new URL(input.url);
      if (input.role !== undefined && input.role !== "chat" && input.role !== "tool" && input.role !== "score" || input.title !== undefined && (typeof input.title !== "string" || input.title.length > 160 || /[\p{Cc}]/u.test(input.title))) throw failure();
      if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== `/${input.role ?? "chat"}` || !url.searchParams.get("token") || url.username || url.password || url.hash || url.searchParams.getAll("token").length !== 1 || [...url.searchParams.keys()].some(key => key !== "token")) throw failure();
      const app = await stageNativeApp(capsule, "Live Smith", "live-smith-native-chat-", options.temporaryDirectory).catch(() => { throw failure(); });
      try { throwIfAborted(input.signal); } catch (error) { await app.dispose(); throw error; }
      const controller = createHostAbortController();
      type Entry = { input: NativeDragInput; token: string; claimed: boolean; prepared: Promise<NativeDragFile> };
      const entries = new Map<string, Entry>();
      const tokens = new Map<string, Entry>();
      let child: ChildProcessWithoutNullStreams;
      try { child = launch(app.executable); }
      catch { await app.dispose(); throw failure(); }
      let closed = false;
      let stopping = false;
      let ready = false;
      let startupCancelled = false;
      let resolveClosed!: () => void;
      const closedPromise = new Promise<void>(resolve => { resolveClosed = resolve; });
      const write = (message: unknown) => { if (!closed && !stopping && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + "\n"); };
      let finishPromise: Promise<void> | undefined;
      const finish = () => finishPromise ??= (async () => {
        closed = true; controller.abort();
        await Promise.allSettled([...entries.values()].map(async entry => {
          const file = await entry.prepared;
          if (!entry.claimed) await file.discard();
        }));
        await app.dispose().catch(() => {}); resolveClosed();
      })();
      return new Promise<NativeChatWindow>((resolve, reject) => {
        let buffer = "";
        const deadline = setTimeout(() => fail(), 30_000);
        const fail = () => {
          if (stopping) return;
          stopping = true; controller.abort(); clearTimeout(deadline); child.kill();
          if (!ready) reject(input.signal?.aborted ? input.signal.reason : failure());
        };
        input.signal?.addEventListener("abort", fail, { once: true });
        child.once("error", () => { fail(); void finish(); });
        child.once("close", () => {
          input.signal?.removeEventListener("abort", fail);
          if (startupCancelled) {
            void finish().then(() => reject(new NativeChatCancelledError()));
          } else {
            if (!ready) fail();
            void finish();
          }
        });
        child.stdin.on("error", fail);
        child.stderr.resume();
        child.stdout.setEncoding("utf8");
        const receive = (message: unknown) => {
          if (!message || typeof message !== "object" || Array.isArray(message)) { fail(); return; }
          const value = message as Record<string, unknown>;
          if (value.type === "cancelled" && Object.keys(value).length === 1 && !ready) {
            startupCancelled = stopping = true;
            clearTimeout(deadline); child.kill(); return;
          }
          if (value.type === "ready" && Object.keys(value).length === 1 && !ready) {
            ready = true; clearTimeout(deadline); resolve({ close: fail, focus: () => write({ type: "focus" }), closed: closedPromise }); return;
          }
          if (value.type === "prepare" && requestId(value.id) && isSafeStorageId(value.sessionId) && isArtifactRef(value.artifact) && (value.artifact.kind === "midi" || value.artifact.kind === "audio")) {
            const id = value.id;
            const prepareArtifact = input.prepareArtifact;
            if (!prepareArtifact) { write({ type: "prepare_failed", id }); return; }
            const key = `${value.sessionId}:${artifactKey(value.artifact)}`;
            let entry = entries.get(key);
            if (!entry) {
              const binding: NativeDragInput = { sessionId: value.sessionId as string, artifact: { ...value.artifact } };
              entry = { input: binding, token: randomUUID(), claimed: false,
                prepared: Promise.resolve().then(() => prepareArtifact({ sessionId: binding.sessionId, artifact: { ...binding.artifact } }, controller.signal)) };
              entries.set(key, entry); tokens.set(entry.token, entry);
            }
            const selected = entry;
            void selected.prepared.then(file => {
              write({ type: "prepared", id, token: selected.token, filePath: file.filePath });
            }, () => {
              if (entries.get(key) === selected) { entries.delete(key); tokens.delete(selected.token); }
              write({ type: "prepare_failed", id });
            });
            return;
          }
          if (value.type === "claim" && requestId(value.id) && typeof value.token === "string") {
            const entry = tokens.get(value.token);
            if (!entry) { write({ type: "claim_failed", id: value.id }); return; }
            const id = value.id;
            void (async () => {
              await entry.prepared;
              throwIfAborted(controller.signal);
              await input.authorizeArtifactClaim?.({ sessionId: entry.input.sessionId, artifact: { ...entry.input.artifact } }, controller.signal);
              throwIfAborted(controller.signal);
              if (closed || stopping) return;
              // Retain only after the final authority check, immediately before AppKit receives its ACK.
              entry.claimed = true;
              write({ type: "claimed", id, token: entry.token });
            })().catch(() => write({ type: "claim_failed", id }));
            return;
          }
          fail();
        };
        child.stdout.on("data", chunk => {
          if (closed || stopping) return;
          buffer += String(chunk);
          if (buffer.length > 65_536) { fail(); return; }
          let newline: number;
          while (!stopping && (newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            try { receive(JSON.parse(line)); } catch { fail(); return; }
          }
        });
        if (input.signal?.aborted) fail();
        else write({ protocol: 1, url: input.url, role: input.role ?? "chat", title: input.title ?? "Live Smith" });
      });
    },
  };
}
