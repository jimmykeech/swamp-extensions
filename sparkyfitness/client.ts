/**
 * HTTP client for a self-hosted SparkyFitness server (v1.14.1).
 *
 * Calls the JSON API under `/api` with a Better Auth API key. Diary logging
 * uses the food, exercise, water, and check-in routes. Query methods read
 * those same routes back. The key is sent as a bearer token and is stripped
 * from every error.
 *
 * @module
 */
const timeoutMs = 20_000;

/** One SparkyFitness HTTP call. `path` starts with `/api`. */
export interface SparkyCall {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  acceptFiles?: boolean;
  /** Status codes that return a body instead of throwing. */
  allow?: number[];
}

/** Connection settings for one SparkyFitness server. */
export interface SparkyTarget {
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
}

/** Failure from the SparkyFitness HTTP API. The message never contains the API key. */
export class SparkyError extends Error {
  readonly status: number;
  readonly path: string;

  constructor(status: number, path: string, detail: string) {
    super(`SparkyFitness ${path} failed (${status}): ${detail}`);
    this.name = "SparkyError";
    this.status = status;
    this.path = path;
  }
}

/** Drop a trailing slash so request paths join once. */
export function sparkyOrigin(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

/** Remove secret values and cap the length of an API error body. */
export function redact(detail: string, secrets: string[]): string {
  let text = detail.replace(/\s+/g, " ").trim();
  for (const secret of secrets) {
    if (secret.length > 0) text = text.replaceAll(secret, "[REDACTED]");
  }
  return text.slice(0, 300);
}

function requestUrl(origin: string, call: SparkyCall): string {
  const url = new URL(`${origin}${call.path}`);
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function callSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!parent) return timeout;
  return AbortSignal.any([parent, timeout]);
}

/**
 * Send one JSON request. A 204 or empty body returns null.
 * Statuses listed in `allow` return the parsed body instead of throwing.
 */
export async function sparkySend(
  target: SparkyTarget,
  call: SparkyCall,
): Promise<{ status: number; body: unknown }> {
  const origin = sparkyOrigin(target.baseUrl);
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${target.apiKey}`,
  };
  if (call.path === "/api/food-entry-meals") {
    headers["X-Meal-Model-Version"] = "2";
  }
  const form = call.body instanceof FormData ? call.body : undefined;
  if (!form && call.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  let response: Response;
  try {
    response = await fetch(requestUrl(origin, call), {
      method: call.method,
      headers,
      body: form ?? JSON.stringify(call.body),
      redirect: "error",
      signal: callSignal(target.signal),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SparkyError(0, call.path, redact(message, [target.apiKey]));
  }
  const type = response.headers.get("content-type") ?? "";
  if (call.acceptFiles && response.ok && type && !type.includes("json")) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      status: response.status,
      body: { contentType: type, base64: bytes.toBase64() },
    };
  }
  const text = await response.text();
  const allowed = call.allow?.includes(response.status) ?? false;
  if (!response.ok && !allowed) {
    throw new SparkyError(
      response.status,
      call.path,
      redact(text, [target.apiKey]),
    );
  }
  if (text.trim() === "") return { status: response.status, body: null };
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    throw new SparkyError(
      response.status,
      call.path,
      redact(text, [target.apiKey]),
    );
  }
}

/**
 * Confirm the server answers `/api/health` and the API key can search foods.
 * Returns a failure message, or null when both calls succeed.
 */
export async function sparkyProbe(
  target: SparkyTarget,
): Promise<string | null> {
  try {
    const health = await sparkySend(target, {
      method: "GET",
      path: "/api/health",
    });
    if (health.status !== 200) {
      return `SparkyFitness health returned ${health.status}`;
    }
    await sparkySend(target, {
      method: "GET",
      path: "/api/foods/search",
      query: { name: "swamp-probe", exactMatch: true },
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
