export const MCP_DESKTOP_NAMES = { codex: "Codex", claude: "Claude Code" } as const;
export const MAX_MCP_CLIENTS = 64;
export type McpDesktop = keyof typeof MCP_DESKTOP_NAMES;
export interface McpInstallation { desktop: McpDesktop; port: number }

export function isMcpDesktop(value: unknown): value is McpDesktop {
  return typeof value === "string" && Object.hasOwn(MCP_DESKTOP_NAMES, value);
}

export function isMcpPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

export function isMcpInstallation(value: unknown): value is McpInstallation {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 2 && isMcpDesktop(item.desktop) && isMcpPort(item.port);
}

export interface McpServerConfig { enabled: boolean; port: number }
export interface McpServerSettings extends McpServerConfig { revision: string }

export function normalizeMcpServerConfig(value: unknown): McpServerConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("MCP server settings require an enabled state and a port.");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || typeof record.enabled !== "boolean" || !isMcpPort(record.port)) throw new Error("Choose an MCP port between 1024 and 65535.");
  return { enabled: record.enabled, port: record.port };
}

export function normalizeMcpServerSettings(value: unknown): McpServerSettings {
  if (value === undefined) return { enabled: false, port: 17853, revision: "0" };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Saved MCP server settings are invalid.");
  const { revision, ...config } = value as Record<string, unknown>;
  if (typeof revision !== "string" || !/^(0|[1-9][0-9]*)$/u.test(revision) || revision.length > 128) throw new Error("Saved MCP server revision is invalid.");
  return { ...normalizeMcpServerConfig(config), revision };
}
