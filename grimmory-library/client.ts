/**
 * HTTP client for a self-hosted Grimmory server (v3.5.1).
 *
 * Logs in with `POST /api/v1/auth/login` and sends the access token as a
 * bearer credential. The password and token are stripped from every error.
 *
 * @module
 */
const timeoutMs = 20_000;

/** One Grimmory HTTP call. `path` starts with `/api/v1`. */
export interface GrimmoryCall {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  query?: Record<string, string | number | boolean | string[] | undefined>;
  body?: unknown;
}

/** Connection settings for one Grimmory server. `token` is filled after login. */
export interface GrimmoryTarget {
  baseUrl: string;
  username: string;
  password: string;
  signal?: AbortSignal;
  token?: string;
}

/** Failure from the Grimmory HTTP API. The message never contains the password or token. */
export class GrimmoryError extends Error {
  readonly status: number;
  readonly path: string;

  constructor(status: number, path: string, detail: string) {
    super(`Grimmory ${path} failed (${status}): ${detail}`);
    this.name = "GrimmoryError";
    this.status = status;
    this.path = path;
  }
}

/** Drop a trailing slash so request paths join once. */
export function grimmoryOrigin(baseUrl: string): string {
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

function requestUrl(origin: string, call: GrimmoryCall): string {
  const url = new URL(`${origin}${call.path}`);
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, item);
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

function callSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!parent) return timeout;
  return AbortSignal.any([parent, timeout]);
}

function secretsOf(target: GrimmoryTarget): string[] {
  return [target.password, target.token ?? ""];
}

async function request(
  target: GrimmoryTarget,
  call: GrimmoryCall,
  token: string,
): Promise<{ status: number; body: unknown }> {
  const origin = grimmoryOrigin(target.baseUrl);
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (call.body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(requestUrl(origin, call), {
      method: call.method,
      headers,
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      signal: callSignal(target.signal),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GrimmoryError(0, call.path, redact(message, secretsOf(target)));
  }
  const text = await response.text();
  if (!response.ok) {
    throw new GrimmoryError(
      response.status,
      call.path,
      redact(text, secretsOf(target)),
    );
  }
  if (text.trim() === "") return { status: response.status, body: null };
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    throw new GrimmoryError(
      response.status,
      call.path,
      redact(text, secretsOf(target)),
    );
  }
}

/**
 * Exchange the username and password for an access token.
 * Stores the token on `target` for later calls in the same method.
 */
export async function grimmoryLogin(target: GrimmoryTarget): Promise<string> {
  const origin = grimmoryOrigin(target.baseUrl);
  const path = "/api/v1/auth/login";
  let response: Response;
  try {
    response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: target.username,
        password: target.password,
      }),
      signal: callSignal(target.signal),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GrimmoryError(0, path, redact(message, secretsOf(target)));
  }
  const text = await response.text();
  if (!response.ok) {
    throw new GrimmoryError(
      response.status,
      path,
      redact(text, secretsOf(target)),
    );
  }
  let body: unknown = null;
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      throw new GrimmoryError(
        response.status,
        path,
        redact(text, secretsOf(target)),
      );
    }
  }
  const token = (body as { accessToken?: unknown } | null)?.accessToken;
  if (typeof token !== "string" || token === "") {
    throw new Error("Grimmory login did not return an access token");
  }
  target.token = token;
  return token;
}

/**
 * Send one JSON request. Logs in on the first call and once more after a 401.
 * A 204 or empty body returns null.
 */
export async function grimmorySend(
  target: GrimmoryTarget,
  call: GrimmoryCall,
): Promise<{ status: number; body: unknown }> {
  const token = target.token ?? await grimmoryLogin(target);
  try {
    return await request(target, call, token);
  } catch (error) {
    if (!(error instanceof GrimmoryError) || error.status !== 401) throw error;
    target.token = undefined;
    const renewed = await grimmoryLogin(target);
    return await request(target, call, renewed);
  }
}

/**
 * Confirm the username and password can log in and list libraries.
 * Returns a failure message, or null when both calls succeed.
 */
export async function grimmoryProbe(
  target: GrimmoryTarget,
): Promise<string | null> {
  try {
    const libraries = await grimmorySend(target, {
      method: "GET",
      path: "/api/v1/libraries",
    });
    if (!Array.isArray(libraries.body)) {
      return "Grimmory library list was not an array";
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
