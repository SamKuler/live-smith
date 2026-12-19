import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { uiMessage, UiMessageError } from "../i18n/ui-message.js";
import { MCP_DESKTOP_NAMES, type McpDesktop, type McpInstallation } from "../model/mcp-server.js";

const serverName = "live-smith";
const setupError = (desktop: McpDesktop) => new UiMessageError(uiMessage(
  "Could not configure {app}. Check that its CLI is installed and try again.", { app: MCP_DESKTOP_NAMES[desktop] }));
const conflict = (desktop: McpDesktop) => new UiMessageError(uiMessage(
  "A live-smith entry already exists in {app}. Review it there before connecting.", { app: MCP_DESKTOP_NAMES[desktop] }));

function headerPath(directory: string, { desktop, port }: McpInstallation) {
  return resolve(directory, "mcp-clients", desktop + "-" + port + ".json");
}

// Both clients support a command that prints a JSON map of request headers.
function headerCommand(directory: string, installation: McpInstallation): string {
  const file = headerPath(directory, installation);
  if (process.platform === "win32") {
    if (/[%"!\r\n]/u.test(file)) throw setupError(installation.desktop);
    return 'cmd.exe /d /v:off /c type "' + file + '"';
  }
  return "/bin/cat '" + file.replaceAll("'", "'\\''") + "'";
}

export async function writeDesktopCredential(directory: string, installation: McpInstallation, token: string) {
  const path = headerPath(directory, installation);
  await mkdir(resolve(directory, "mcp-clients"), { mode: 0o700, recursive: true });
  const temporary = path + "." + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify({ Authorization: "Bearer " + token }), { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function clearDesktopCredential(directory: string, installation: McpInstallation) {
  return rm(headerPath(directory, installation), { force: true });
}

function executables(desktop: McpDesktop): string[] {
  const name = process.platform === "win32" ? desktop + ".exe" : desktop;
  const paths = [name, join(homedir(), ".local", "bin", name)];
  if (process.platform === "darwin") {
    paths.push(join("/opt/homebrew/bin", name), join("/usr/local/bin", name));
    if (desktop === "codex") paths.push("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
      "/Applications/Codex.app/Contents/Resources/codex");
  }
  return paths;
}

async function runCli(desktop: McpDesktop, args: string[], configure: (child: ChildProcessWithoutNullStreams) => Promise<void>) {
  for (const file of executables(desktop)) {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(file, args, { cwd: homedir(), shell: false, windowsHide: true, timeout: 15000 });
      await once(child, "spawn");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw setupError(desktop);
    }
    // CLI diagnostics and configuration responses may contain unrelated credentials.
    child.stderr.resume();
    child.stdin.on("error", () => child.kill());
    try {
      const [[code]] = await Promise.all([once(child, "close"), configure(child)]);
      if (code !== 0) throw setupError(desktop);
      return;
    } catch (error) {
      child.kill();
      if (error instanceof UiMessageError) throw error;
      throw setupError(desktop);
    }
  }
  throw setupError(desktop);
}

interface ConfigLayer { name: { type: string }; version: string }
interface ConfigRead {
  layers: ConfigLayer[];
  config: { mcp_servers?: Record<string, { url?: string; http_headers_helper?: string }> };
}

async function configureCodex(url: string, helper: string) {
  await runCli("codex", ["app-server", "--listen", "stdio://"], async child => {
    const lines = createInterface({ input: child.stdout });
    const replies = lines[Symbol.asyncIterator]();
    let id = 0;
    async function request<T>(method: string, params: object): Promise<T> {
      child.stdin.write(JSON.stringify({ id: ++id, method, params }) + "\n");
      for (;;) {
        const line = await replies.next();
        if (line.done) throw setupError("codex");
        const reply = JSON.parse(line.value);
        if (reply.id !== id) continue;
        if (reply.error) throw setupError("codex");
        return reply.result;
      }
    }
    try {
      await request("initialize", { clientInfo: { name: "live_smith", title: "Live Smith", version: "1" } });
      child.stdin.write('{"method":"initialized","params":{}}\n');
      const current = await request<ConfigRead>("config/read", { includeLayers: true });
      const existing = current.config.mcp_servers?.[serverName];
      if (existing) {
        if (existing.http_headers_helper !== helper || existing.url !== url) throw conflict("codex");
        return;
      }
      const user = current.layers.find(layer => layer.name.type === "user");
      if (!user?.version) throw setupError("codex");
      const write = await request<{status: string}>("config/value/write", {
        keyPath: "mcp_servers." + serverName, mergeStrategy: "replace", expectedVersion: user.version,
        value: { url, http_headers_helper: helper },
      });
      if (write.status !== "ok") throw setupError("codex");
    } finally {
      lines.close();
      child.stdin.end();
    }
  });
}

export async function configureDesktop(directory: string, installation: McpInstallation) {
  const helper = headerCommand(directory, installation);
  const url = "http://127.0.0.1:" + installation.port + "/mcp";
  if (installation.desktop === "codex") return configureCodex(url, helper);
  try {
    await runCli("claude", ["mcp", "add-json", "--scope", "user", serverName, "-"], async child => {
      child.stdout.resume();
      child.stdin.end(JSON.stringify({ type: "http", url, headersHelper: helper }));
    });
  } catch (error) {
    // add-json refuses duplicates. Reuse only the exact helper left after revocation.
    const path = join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json");
    let existing;
    try { existing = JSON.parse(await readFile(path, "utf8")).mcpServers?.[serverName]; } catch { throw error; }
    if (!existing) throw error;
    if (existing.type !== "http" || existing.url !== url || existing.headersHelper !== helper) throw conflict("claude");
  }
}
