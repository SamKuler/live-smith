import { URL } from 'node:url';
import type { IncomingMessage } from 'node:http';
import type { RawData } from 'ws';

export function authenticatedWindowUrl(request: IncomingMessage, origin: string, token: string, requireOrigin = false): URL | undefined {
  try {
    const url = new URL(request.url ?? '/', origin);
    if (request.headers.host !== new URL(origin).host || requireOrigin && request.headers.origin !== origin ||
        url.searchParams.get('token') !== token || [...url.searchParams.keys()].some(key => key !== 'token')) return undefined;
    return url;
  } catch { return undefined; }
}

export interface WindowRpcRequest { id: string; instanceId: string; method: string; params: unknown }
export function parseWindowRpcRequest(bytes: RawData, instanceId: string, inFlight: ReadonlySet<string>): WindowRpcRequest | undefined {
  let input: unknown;
  try { input = JSON.parse(bytes.toString()); } catch { return undefined; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const request = input as Record<string, unknown>;
  if (Object.keys(request).sort().join(',') !== 'id,instanceId,method,params' || request.instanceId !== instanceId ||
      typeof request.id !== 'string' || !/^[0-9]{1,12}$/u.test(request.id) || typeof request.method !== 'string' || inFlight.has(request.id) || inFlight.size >= 32) return undefined;
  return request as unknown as WindowRpcRequest;
}
