import { randomUUID } from "node:crypto";
import { uiMessage, UiMessageError } from "../../i18n/ui-message.js";
import { MAX_MCP_CLIENTS, MCP_DESKTOP_NAMES, type McpDesktop, type McpInstallation } from "../../model/mcp-server.js";
import {
  bindMcpServerClient, createMcpServerClient, listMcpServerClients, revokeMcpServerClient,
  rotateMcpServerClient,
} from "../../storage/mcp-server-auth.js";
import { createSession, deleteSession, listSessions } from "../../storage/sessions.js";
import { requestConfigurationFence } from "../session/session-fences.js";
import { sessionMutationFenceKey } from "../session/session-mutation-fence.js";
import { clearDesktopCredential, configureDesktop, writeDesktopCredential } from "../../runtime/mcp-desktop.js";

interface Access {
  directory: string;
  projectKey(): string;
  port(): number | undefined;
  url(): string;
  changed(id?: string): Promise<void>;
  configure?: typeof configureDesktop;
}

export function mcpClientAccess(access: Access) {
  const { directory } = access;
  // Revocation must be able to abort a tool while it holds the request configuration fence.
  const run = <T>(action: () => Promise<T>) => requestConfigurationFence.run(
    sessionMutationFenceKey(directory, "mcp-clients"), action);
  const changed = () => new UiMessageError(uiMessage("The MCP settings changed. Reopen MCP settings and try again."));

  async function find(id: string, generation: string) {
    const client = (await listMcpServerClients(directory)).find(entry => entry.id === id);
    if (!client || client.generation !== generation) throw changed();
    return client;
  }

  async function inSession<T>(projectKey: string, title: string, sessionId: string | undefined,
    action: (sessionId: string) => Promise<T>): Promise<T> {
    if (sessionId) {
      const session = (await listSessions(directory, projectKey)).find(entry => entry.id === sessionId && !entry.archivedAt);
      if (!session) throw new UiMessageError(uiMessage("Choose an active Session in the current Live Set."));
      return action(session.id);
    }
    const session = await createSession(directory, { projectKey, title, approvalMode: "manual",
      scope: { kind: "selection", identity: "external-" + randomUUID(), label: "Live Set" } });
    try { return await action(session.id); }
    catch (error) { await deleteSession(directory, session.id); throw error; }
  }

  function assertTarget(projectKey: string, port: number) {
    if (access.port() !== port || access.projectKey() !== projectKey) throw changed();
  }

  async function storeHeaders(installation: McpInstallation, token: string) {
    try { await writeDesktopCredential(directory, installation, token); }
    catch { throw new UiMessageError(uiMessage("Could not save the private client credential.")); }
  }

  return {
    createClient: (name: string, sessionId?: string) => requestConfigurationFence.run(sessionMutationFenceKey(directory, "request-configuration"), async () => {
      const projectKey = access.projectKey();
      const result = await inSession(projectKey, name, sessionId, id =>
        createMcpServerClient(directory, { name, projectKey, sessionId: id }));
      await access.changed();
      return { ...result, url: access.url() };
    }),

    connectDesktop: (desktop: McpDesktop, port: number, projectKey: string) => run(async () => {
      assertTarget(projectKey, port);
      const clients = await listMcpServerClients(directory);
      if (clients.some(c => c.installation?.desktop === desktop)) throw changed();
      if (clients.length >= MAX_MCP_CLIENTS) throw new UiMessageError(uiMessage("Remove an unused MCP client before creating another."));
      const installation = { desktop, port };
      await (access.configure ?? configureDesktop)(directory, installation);
      assertTarget(projectKey, port);
      const name = MCP_DESKTOP_NAMES[desktop];
      await inSession(projectKey, name, undefined, async sessionId => {
        const { client, token } = await createMcpServerClient(directory, { name, projectKey, sessionId, installation });
        try {
          await storeHeaders(installation, token);
          assertTarget(projectKey, port);
        } catch (error) {
          await revokeMcpServerClient(directory, client.id, client.generation);
          await clearDesktopCredential(directory, installation);
          throw error;
        }
      });
      await access.changed();
    }),

    authorizeClient: (id: string, generation: string, projectKey: string, port: number) => run(async () => {
      const client = await find(id, generation);
      assertTarget(projectKey, port);
      if (client.installation && client.installation.port !== port) throw changed();
      await inSession(projectKey, client.name, undefined, async sessionId => {
        assertTarget(projectKey, port);
        await bindMcpServerClient(directory, id, generation, projectKey, sessionId);
      });
      await access.changed(id);
    }),

    rotateClient: (id: string, generation: string) => run(async () => {
      const client = await find(id, generation);
      if (client.installation) throw changed();
      const result = await rotateMcpServerClient(directory, id, generation);
      await access.changed(id);
      return { ...result, url: access.url() };
    }),

    revokeClient: (id: string, generation: string) => run(async () => {
      const client = await find(id, generation);
      await revokeMcpServerClient(directory, id, generation);
      await access.changed(id);
      if (client.installation) await clearDesktopCredential(directory, client.installation);
    }),
  };
}
