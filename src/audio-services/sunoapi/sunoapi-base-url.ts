import { isLoopbackHostname } from "../../model/loopback-hostname.js";

export const SUNOAPI_BASE_URL_ERROR =
  "Enter a SunoAPI service base URL with HTTPS, or HTTP for a loopback address. Use the service root or deployment prefix without an operation path, credentials, query, or fragment.";

export const SUNOAPI_BASE_URL_CREDENTIAL_ERROR = "Enter an API base URL without API credentials.";

export function normalizeSunoApiBaseUrl(value: unknown, Url: new (value: string) => URL): string | undefined {
  if (typeof value !== "string" || value.length > 2048 ||
      /[\s\x00-\x1f\x7f\\?#]/u.test(value)) return undefined;
  const authority = /^https?:\/\/([^/]+)/iu.exec(value)?.[1];
  if (!authority || authority.includes("@")) return undefined;
  try {
    if (/[\s\x00-\x1f\x7f\\]/u.test(decodeURIComponent(value))) return undefined;
    const url = new Url(value);
    if (url.username || url.password || url.protocol === "http:" && !isLoopbackHostname(url.hostname)) return undefined;
    const prefix = url.pathname.replace(/\/+$/u, "");
    if (/\/api\/v1\/generate(?:\/record-info)?\/*$/u.test(decodeURIComponent(prefix))) return undefined;
    const normalized = url.origin + prefix;
    return normalized.length <= 2048 ? normalized : undefined;
  } catch {
    return undefined;
  }
}

export function sunoApiBaseUrlContainsKey(baseUrl: string, apiKey: string): boolean {
  return Boolean(apiKey) && decodeURIComponent(baseUrl).toLowerCase().includes(apiKey.toLowerCase());
}
