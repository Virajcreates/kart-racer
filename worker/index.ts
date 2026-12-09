export interface AssetsBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  readonly ASSETS: AssetsBinding;
  readonly CF_TURN_KEY_ID?: string;
  readonly CF_TURN_API_TOKEN?: string;
  readonly METERED_TURN_URL?: string;
}

export interface IceServerEntry {
  readonly urls: string | readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

const NO_STORE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

function jsonTurnResponse(iceServers: IceServerEntry[]): Response {
  return new Response(JSON.stringify({ iceServers }), {
    status: 200,
    headers: NO_STORE_HEADERS,
  });
}

function normalizeIceServers(raw: unknown): IceServerEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? [raw]
      : [];
  const valid: IceServerEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const urls = rec.urls;
    if (typeof urls !== 'string' && !Array.isArray(urls)) continue;
    const normalizedUrls = Array.isArray(urls)
      ? urls.filter((u): u is string => typeof u === 'string' && u.length > 0)
      : urls;
    if (
      (typeof normalizedUrls === 'string' && normalizedUrls.length === 0) ||
      (Array.isArray(normalizedUrls) && normalizedUrls.length === 0)
    ) {
      continue;
    }
    const entry: {
      urls: string | string[];
      username?: string;
      credential?: string;
    } = {
      urls: normalizedUrls,
    };
    if (typeof rec.username === 'string' && rec.username.length > 0) {
      entry.username = rec.username;
    }
    if (typeof rec.credential === 'string' && rec.credential.length > 0) {
      entry.credential = rec.credential;
    }
    valid.push(entry);
  }
  return valid;
}

async function fetchCloudflareTurn(
  keyId: string,
  apiToken: string,
): Promise<IceServerEntry[]> {
  const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ttl: 3600 }),
  });
  if (!resp.ok) {
    return [];
  }
  const data = (await resp.json()) as { iceServers?: unknown };
  return normalizeIceServers(data?.iceServers);
}

async function fetchMeteredTurn(meteredUrl: string): Promise<IceServerEntry[]> {
  const resp = await fetch(meteredUrl, { method: 'GET' });
  if (!resp.ok) {
    return [];
  }
  const data = (await resp.json()) as unknown;
  if (Array.isArray(data)) {
    return normalizeIceServers(data);
  }
  if (data && typeof data === 'object' && 'iceServers' in data) {
    return normalizeIceServers((data as { iceServers?: unknown }).iceServers);
  }
  return [];
}

async function handleTurnRequest(env: WorkerEnv): Promise<Response> {
  try {
    if (env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) {
      const cfServers = await fetchCloudflareTurn(
        env.CF_TURN_KEY_ID,
        env.CF_TURN_API_TOKEN,
      );
      if (cfServers.length > 0) {
        return jsonTurnResponse(cfServers);
      }
    }

    if (env.METERED_TURN_URL) {
      const meteredServers = await fetchMeteredTurn(env.METERED_TURN_URL);
      if (meteredServers.length > 0) {
        return jsonTurnResponse(meteredServers);
      }
    }
  } catch {
    // Gracefully fall back to STUN-only when TURN API is unreachable or misconfigured
  }

  return jsonTurnResponse([]);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname === '/api/turn' &&
      (request.method === 'GET' || request.method === 'POST')
    ) {
      return handleTurnRequest(env);
    }
    return env.ASSETS.fetch(request);
  },
};
