/**
 * Long-term memory on an OpenViking server.
 *
 * Recall assembles an injection-ready memory block. Search, list, and read
 * inspect the memories tree. Remember writes one markdown file and waits until
 * it is indexed. Record, commit, and extraction turn a short conversation into
 * memories OpenViking extracts in the background. The API key stays in a vault.
 *
 * Calls the OpenViking HTTP API: search with `mode=context` for recall, find
 * or list-mode search for hits, filesystem list and content read/write/delete
 * under `viking://~/memories`, and session create, message batch, commit, and
 * task status for extraction. Context mode cannot take a target URI.
 *
 * @module
 */
import { z } from "npm:zod@4.1.12";

const MEMORIES_ROOT = "viking://~/memories";
const LIST_PAGE = 100;

/** Arguments shared by every method. The API key is a vault reference. */
const GlobalArgsSchema = z.object({
  baseUrl: z.string().min(1).default("http://127.0.0.1:1933").describe(
    "OpenViking server URL, without a trailing slash. The default is the local server.",
  ),
  apiKey: z.string().min(1).meta({ sensitive: true }).describe(
    "OpenViking API key. Pass `${{ vault.get('<vault>', '<key>') }}`.",
  ),
  account: z.string().min(1).optional().describe(
    "Account sent as X-OpenViking-Account. Omit it for a normal API-key server.",
  ),
  user: z.string().min(1).optional().describe(
    "User sent as X-OpenViking-User. Omit it for a normal API-key server.",
  ),
  timeoutSeconds: z.number().int().positive().max(300).default(120).describe(
    "HTTP timeout in seconds. Remember and commit wait on the server, so leave room for indexing.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** One assembled memory passage from a context-mode search. */
const PassageSchema = z.object({
  uri: z.string(),
  category: z.string(),
  score: z.number().nullable(),
  detail: z.string(),
  text: z.string(),
  origin: z.string().nullable(),
  query: z.string(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

/** The injection-ready block from the latest recall. */
const RecallSchema = z.object({
  query: z.string(),
  sessionId: z.string().nullable(),
  purpose: z.string().nullable(),
  rendered: z.string(),
  digest: z.string(),
  candidates: z.number().int(),
  returned: z.number().int(),
  dropped: z.number().int(),
  usedTokens: z.number().int().nullable(),
  maxTokens: z.number().int(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

/** One ranked memory hit. */
const HitSchema = z.object({
  uri: z.string(),
  contextType: z.string(),
  score: z.number().nullable(),
  level: z.number().int().nullable(),
  abstract: z.string().nullable(),
  category: z.string().nullable(),
  query: z.string(),
  total: z.number().int(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

/** Totals for the latest search. */
const SearchRunSchema = z.object({
  query: z.string(),
  targetUri: z.string(),
  total: z.number().int(),
  returned: z.number().int(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

/** One file or directory under the memories tree. */
const FileSchema = z.object({
  uri: z.string(),
  name: z.string(),
  isDir: z.boolean(),
  size: z.number().int().nullable(),
  parentUri: z.string(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

/** Roll-up of the latest directory listing. */
const ListingSchema = z.object({
  uri: z.string(),
  count: z.number().int(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

/** Full text of one memory file. */
const DocumentSchema = z.object({
  uri: z.string(),
  content: z.string(),
  fetchedAt: z.string(),
});

/** Receipt for a file written into the memories tree. */
const MemoryWriteSchema = z.object({
  uri: z.string(),
  mode: z.enum(["replace", "append"]),
  writtenBytes: z.number().int(),
  contentUpdated: z.boolean(),
  semanticStatus: z.string(),
  vectorStatus: z.string(),
  fetchedAt: z.string(),
});

/** Receipt for a deleted memory file or directory. */
const DeletionSchema = z.object({
  uri: z.string(),
  recursive: z.boolean(),
  fetchedAt: z.string(),
});

/** A session that holds messages waiting to be committed. */
const SessionSchema = z.object({
  sessionId: z.string(),
  uri: z.string(),
  added: z.number().int(),
  fetchedAt: z.string(),
});

/** Commit acceptance or the later extraction task. */
const ExtractionSchema = z.object({
  sessionId: z.string(),
  status: z.string(),
  taskId: z.string().nullable(),
  archiveUri: z.string().nullable(),
  archived: z.boolean().nullable(),
  reason: z.string().nullable(),
  memories: z.string().nullable(),
  fetchedAt: z.string(),
});

const PurposeSchema = z.enum(["chat", "coding"]);
const WriteModeSchema = z.enum(["replace", "append"]);
const IdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,200}$/);

const RecallArgs = z.object({
  query: z.string().min(1).max(8000).describe(
    "What to recall from long-term memory",
  ),
  sessionId: IdSchema.optional().describe(
    "OpenViking session id. When set, recall can expand the query from that conversation.",
  ),
  purpose: PurposeSchema.optional().describe(
    "Omit so limit applies. chat or coding turns on OpenViking category quotas, which ignore limit.",
  ),
  maxTokens: z.number().int().min(100).max(8000).default(1600).describe(
    "Token budget for the assembled memory block",
  ),
  limit: z.number().int().min(1).max(50).default(10).describe(
    "Candidate ceiling. Ignored when purpose is chat or coding.",
  ),
});

const SearchArgs = z.object({
  query: z.string().min(1).max(8000).describe("Text to match against memories"),
  targetUri: z.string().min(1).optional().describe(
    "Directory under viking://~/memories. Omit to search the whole memories tree.",
  ),
  sessionId: IdSchema.optional().describe(
    "OpenViking session id. When set, search uses conversation context.",
  ),
  limit: z.number().int().min(1).max(50).default(10).describe(
    "Maximum hits to return",
  ),
});

const ListArgs = z.object({
  uri: z.string().min(1).optional().describe(
    "Directory under viking://~/memories. Omit for the memories root.",
  ),
  recursive: z.boolean().default(false).describe(
    "List nested files as well as the directory itself",
  ),
  limit: z.number().int().min(1).max(1000).default(1000).describe(
    "Maximum entries to store. The listing is marked truncated when more remain.",
  ),
});

const ReadArgs = z.object({
  uri: z.string().min(1).describe(
    "Memory file, as a viking:// URI or a path such as preferences/coffee.md",
  ),
});

const RememberArgs = z.object({
  path: z.string().min(1).describe(
    "File under viking://~/memories, for example events/2026/japan.md",
  ),
  content: z.string().min(1).max(256_000).describe("Markdown or text to store"),
  mode: WriteModeSchema.default("replace").describe(
    "replace overwrites the file. append adds to it.",
  ),
});

const ForgetArgs = z.object({
  path: z.string().min(1).describe(
    "File or directory under viking://~/memories. The memories root itself is refused.",
  ),
  recursive: z.boolean().default(false).describe(
    "Required when path is a directory",
  ),
});

const MessageSchema = z.object({
  role: z.enum(["user", "assistant"]).describe("Speaker of this turn"),
  content: z.string().min(1).max(64_000).describe("Turn text"),
});

const RecordArgs = z.object({
  messages: z.array(MessageSchema).min(1).max(50).describe(
    "Turns to append. A new session is created when sessionId is omitted.",
  ),
  sessionId: IdSchema.optional().describe(
    "Existing session to append to. Omit to create one.",
  ),
});

const CommitArgs = z.object({
  sessionId: IdSchema.describe("Session to archive and extract memories from"),
});

const ExtractionArgs = z.object({
  sessionId: IdSchema.describe("Session the commit belonged to"),
  taskId: IdSchema.describe("Task id returned by commit"),
});

type RecallArgsType = z.infer<typeof RecallArgs>;
type SearchArgsType = z.infer<typeof SearchArgs>;
type ListArgsType = z.infer<typeof ListArgs>;
type ReadArgsType = z.infer<typeof ReadArgs>;
type RememberArgsType = z.infer<typeof RememberArgs>;
type ForgetArgsType = z.infer<typeof ForgetArgs>;
type RecordArgsType = z.infer<typeof RecordArgs>;
type CommitArgsType = z.infer<typeof CommitArgs>;
type ExtractionArgsType = z.infer<typeof ExtractionArgs>;

/** Logger swamp passes into a method. */
type Logger = {
  info: (message: string, props?: Record<string, unknown>) => void;
};

type Write = (
  specName: string,
  name: string,
  data: Record<string, unknown>,
) => Promise<{ name: string }>;

/** Runtime context for a method. */
type MethodContext = {
  globalArgs: GlobalArgs;
  signal?: AbortSignal;
  logger?: Logger;
  writeResource: Write;
};

/** Runtime context for the reachable check. */
type CheckContext = {
  globalArgs: GlobalArgs;
  signal?: AbortSignal;
};

type Call = {
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

type Envelope = {
  result: unknown;
  hasMore: boolean;
};

/** HTTP failure from OpenViking. `status` is the response code. */
class VikingHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "VikingHttpError";
    this.status = status;
  }
}

type ListedFile = {
  uri: string;
  name: string;
  isDir: boolean;
  size: number | null;
};

const resource = {
  lifetime: "infinite" as const,
  garbageCollection: 30,
};

function data(value: object): Record<string, unknown> {
  return { ...value };
}

function log(
  ctx: MethodContext,
  message: string,
  props?: Record<string, unknown>,
) {
  ctx.logger?.info(message, props);
}

function originOf(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("baseUrl must be an absolute http or https URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("baseUrl must be an absolute http or https URL");
  }
  return trimmed;
}

function redact(detail: string, secrets: string[]): string {
  let text = detail.replace(/\s+/g, " ").trim();
  for (const secret of secrets) {
    if (secret.length > 0) text = text.replaceAll(secret, "[REDACTED]");
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textField(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function numberField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function boolField(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function intField(value: unknown): number | null {
  const number = numberField(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

/** Stable resource name derived from a URI. */
function instanceKey(prefix: string, value: string): string {
  const leaf = value.split("/").filter((part) => part.length > 0).pop() ??
    "item";
  const clean = leaf.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 40) || "item";
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${prefix}-${clean}-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function safeSegment(part: string): boolean {
  if (part !== part.trim() || part === "." || part === "..") return false;
  if (part.includes("\\") || part.includes("\0")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_. -]*$/.test(part);
}

/**
 * Resolve user input to a URI under the authenticated user's memories.
 * Relative paths are joined onto `viking://~/memories`.
 */
function resolveMemoryUri(
  input: string | undefined,
  options: { file: boolean; allowRoot: boolean },
): string {
  const raw = (input ?? "").trim();
  const uri =
    (raw === ""
      ? MEMORIES_ROOT
      : raw.startsWith("viking://")
      ? raw
      : `${MEMORIES_ROOT}/${raw}`).replace(/\/+$/, "");
  const rest = uri.startsWith("viking://") ? uri.slice("viking://".length) : "";
  const parts = rest.split("/").filter((part) => part.length > 0);
  let tail: string[] = [];
  if (parts[0] === "~" && parts[1] === "memories") {
    tail = parts.slice(2);
  } else if (
    parts[0] === "user" && parts[2] === "memories" &&
    safeSegment(parts[1] ?? "")
  ) {
    tail = parts.slice(3);
  } else {
    throw new Error(
      "Path must stay under viking://~/memories/. Pass a relative path such as preferences/coffee.md.",
    );
  }
  if (!tail.every(safeSegment)) {
    throw new Error(
      "Path must stay under viking://~/memories/ and cannot contain '..' or empty segments.",
    );
  }
  if (!options.allowRoot && tail.length === 0) {
    throw new Error(
      "Refusing to target the memories root. Pass a file or directory inside viking://~/memories/.",
    );
  }
  if (options.file && !/\.(md|txt)$/i.test(uri)) {
    throw new Error(
      "Memory files must end in .md or .txt, for example events/2026/japan trip.md.",
    );
  }
  return uri;
}

function secretsOf(args: GlobalArgs): string[] {
  return [args.apiKey];
}

/** Directory that contains a Viking URI. */
function parentOf(uri: string): string {
  const index = uri.lastIndexOf("/");
  return index > "viking://".length ? uri.slice(0, index) : uri;
}

function headersOf(args: GlobalArgs, json: boolean): Headers {
  const headers = new Headers();
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${args.apiKey}`);
  headers.set("X-API-Key", args.apiKey);
  if (args.account) headers.set("X-OpenViking-Account", args.account);
  if (args.user) headers.set("X-OpenViking-User", args.user);
  if (json) headers.set("Content-Type", "application/json");
  return headers;
}

function callSignal(
  parent: AbortSignal | undefined,
  timeoutSeconds: number,
): AbortSignal {
  const timeout = AbortSignal.timeout((timeoutSeconds || 120) * 1000);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

function requestUrl(origin: string, call: Call): string {
  const url = new URL(`${origin}${call.path}`);
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function requestEnvelope(
  args: GlobalArgs,
  call: Call,
  signal?: AbortSignal,
): Promise<Envelope> {
  const origin = originOf(args.baseUrl);
  const url = requestUrl(origin, call);
  let response: Response;
  try {
    response = await fetch(url, {
      method: call.method,
      headers: headersOf(args, call.body !== undefined),
      body: call.body !== undefined ? JSON.stringify(call.body) : undefined,
      signal: callSignal(signal, args.timeoutSeconds),
      redirect: "error",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `OpenViking ${call.path} failed (transient): ${
        redact(message, secretsOf(args))
      }`,
    );
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text.trim().length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  const record = asRecord(payload);
  if (!response.ok || record?.status === "error") {
    const error = asRecord(record?.error);
    const detail = textField(error?.message) ??
      (text.trim().length > 0 ? text : response.statusText);
    const kind = isTransient(response.status) ? "transient" : "permanent";
    throw new VikingHttpError(
      response.status,
      `OpenViking ${call.path} failed (${kind}, HTTP ${response.status}): ${
        redact(detail, secretsOf(args))
      }`,
    );
  }
  return {
    result: record && "result" in record ? record.result : payload,
    hasMore: record?.has_more === true,
  };
}

async function requestResult(
  args: GlobalArgs,
  call: Call,
  signal?: AbortSignal,
): Promise<unknown> {
  return (await requestEnvelope(args, call, signal)).result;
}

function asList(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  const record = asRecord(result);
  return Array.isArray(record?.entries) ? record.entries : [];
}

function parseListed(item: unknown): ListedFile | null {
  const record = asRecord(item);
  const uri = textField(record?.uri);
  if (!record || !uri) return null;
  const name = textField(record.name) ??
    uri.split("/").filter((part) => part.length > 0).pop() ??
    uri;
  if (name.startsWith(".")) return null;
  const flag = boolField(record.isDir) ?? boolField(record.is_dir);
  return {
    uri,
    name,
    isDir: flag ?? uri.endsWith("/"),
    size: intField(record.size),
  };
}

function collectHits(result: unknown): Array<Record<string, unknown>> {
  const record = asRecord(result);
  if (!record) return [];
  const hits: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const bucket of ["memories", "resources", "skills"]) {
    const items = record[bucket];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const row = asRecord(item);
      const uri = textField(row?.uri);
      if (!row || !uri || seen.has(uri)) continue;
      const contextType = textField(row.context_type) ??
        (bucket === "memories" ? "memory" : bucket.replace(/s$/, ""));
      if (contextType !== "memory") continue;
      seen.add(uri);
      hits.push(row);
    }
  }
  return hits;
}

function formatMemories(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const parts = Object.entries(record)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([name, count]) => `${name}=${count}`);
  return parts.length > 0 ? parts.sort().join(", ") : null;
}

function extractionRecord(
  sessionId: string,
  source: Record<string, unknown>,
  fetchedAt: string,
) {
  const nested = asRecord(source.result) ?? {};
  const error = asRecord(source.error) ?? asRecord(nested.error);
  return ExtractionSchema.parse({
    sessionId,
    status: textField(source.status) ?? textField(nested.status) ?? "unknown",
    taskId: textField(source.task_id) ?? textField(nested.task_id),
    archiveUri: textField(source.archive_uri) ?? textField(nested.archive_uri),
    archived: boolField(source.archived) ?? boolField(nested.archived),
    reason: textField(source.reason) ?? textField(nested.reason) ??
      textField(error?.message),
    memories: formatMemories(source.memories_extracted) ??
      formatMemories(nested.memories_extracted),
    fetchedAt,
  });
}

function extractionName(sessionId: string, taskId: string | null): string {
  return taskId ? `task-${taskId}` : `session-${sessionId}`;
}

/** Confirm the server is ready and the API key can see the user root. */
async function reachable(ctx: CheckContext) {
  try {
    await requestResult(
      ctx.globalArgs,
      { method: "GET", path: "/ready" },
      ctx.signal,
    );
    let listed: Envelope;
    try {
      listed = await requestEnvelope(ctx.globalArgs, {
        method: "GET",
        path: "/api/v1/fs/ls",
        query: {
          uri: MEMORIES_ROOT,
          simple: true,
          abs_limit: 1,
          node_limit: 1,
        },
      }, ctx.signal);
    } catch (error) {
      if (error instanceof VikingHttpError && error.status === 404) {
        return { pass: true };
      }
      throw error;
    }
    if (
      !Array.isArray(listed.result) && asRecord(listed.result) === null &&
      listed.result !== null
    ) {
      return {
        pass: false,
        errors: ["OpenViking listed memories in an unexpected shape"],
      };
    }
    return { pass: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { pass: false, errors: [message] };
  }
}

/** Assemble memories into one block a later step can inject. */
async function recall(args: RecallArgsType, ctx: MethodContext) {
  const purpose = args.purpose;
  const maxTokens = args.maxTokens ?? 1600;
  const limit = args.limit ?? 10;
  log(ctx, "Recalling OpenViking memories", {
    purpose: purpose ?? null,
    maxTokens,
    limit,
  });
  const result = asRecord(
    await requestResult(ctx.globalArgs, {
      method: "POST",
      path: "/api/v1/search/search",
      body: {
        query: args.query,
        mode: "context",
        context_type: "memory",
        max_tokens: maxTokens,
        limit,
        ...(purpose ? { purpose } : {}),
        ...(args.sessionId ? { session_id: args.sessionId } : {}),
      },
    }, ctx.signal),
  );
  const entries = Array.isArray(result?.entries) ? result.entries : [];
  const stats = asRecord(result?.stats) ?? {};
  const returned = entries.length;
  const candidates = intField(stats.candidates) ?? returned;
  const dropped = intField(stats.dropped) ?? 0;
  const truncated = dropped > 0 || candidates > returned;
  const fetchedAt = new Date().toISOString();
  const handles = [];
  handles.push(
    await ctx.writeResource(
      "recall",
      "latest",
      data(RecallSchema.parse({
        query: args.query,
        sessionId: args.sessionId ?? null,
        purpose: purpose ?? null,
        rendered: typeof result?.rendered === "string" ? result.rendered : "",
        digest: typeof result?.digest === "string" ? result.digest : "",
        candidates,
        returned,
        dropped,
        usedTokens: intField(stats.used_tokens),
        maxTokens: intField(stats.max_tokens) ?? maxTokens,
        truncated,
        fetchedAt,
      })),
    ),
  );
  const seen = new Set<string>();
  for (const entry of entries) {
    const row = asRecord(entry);
    const uri = textField(row?.uri);
    if (!row || !uri || seen.has(uri)) continue;
    seen.add(uri);
    handles.push(
      await ctx.writeResource(
        "passage",
        instanceKey("passage", uri),
        data(PassageSchema.parse({
          uri,
          category: textField(row.category) ?? "unknown",
          score: numberField(row.score),
          detail: textField(row.detail) ?? "unknown",
          text: typeof row.text === "string" ? row.text : "",
          origin: textField(row.origin),
          query: args.query,
          truncated,
          fetchedAt,
        })),
      ),
    );
  }
  log(ctx, "Recalled OpenViking memories", { returned, truncated });
  return { dataHandles: handles };
}

/** Rank memories that match a query. */
async function search(args: SearchArgsType, ctx: MethodContext) {
  const targetUri = resolveMemoryUri(args.targetUri, {
    file: false,
    allowRoot: true,
  });
  const limit = args.limit ?? 10;
  const session = Boolean(args.sessionId);
  log(ctx, "Searching OpenViking memories", { limit, session });
  const body: Record<string, unknown> = {
    query: args.query,
    target_uri: targetUri,
    context_type: "memory",
    limit,
  };
  if (args.sessionId) {
    body.mode = "list";
    body.session_id = args.sessionId;
  }
  const result = await requestResult(ctx.globalArgs, {
    method: "POST",
    path: session ? "/api/v1/search/search" : "/api/v1/search/find",
    body,
  }, ctx.signal);
  const record = asRecord(result);
  const hits = collectHits(result);
  const kept = hits.slice(0, limit);
  const total = intField(record?.total) ?? hits.length;
  // `total` counts every returned context, including ones this method skips.
  // Truncation means memory hits were left out of this page.
  const truncated = hits.length > kept.length;
  const fetchedAt = new Date().toISOString();
  const searchRun = SearchRunSchema.parse({
    query: args.query,
    targetUri,
    total,
    returned: kept.length,
    truncated,
    fetchedAt,
  });
  const storedHits = kept.flatMap((hit) => {
    const uri = textField(hit.uri);
    if (!uri) return [];
    return [{
      name: instanceKey("hit", uri),
      data: HitSchema.parse({
        uri,
        contextType: "memory",
        score: numberField(hit.score),
        level: intField(hit.level),
        abstract: textField(hit.abstract),
        category: textField(hit.category),
        query: args.query,
        total,
        truncated,
        fetchedAt,
      }),
    }];
  });
  const handles = [];
  handles.push(
    await ctx.writeResource("searchRun", "latest", data(searchRun)),
  );
  for (const hit of storedHits) {
    handles.push(
      await ctx.writeResource("hit", hit.name, data(hit.data)),
    );
  }
  log(ctx, "Searched OpenViking memories", {
    returned: kept.length,
    truncated,
  });
  return { dataHandles: handles };
}

/** List files and directories in the memories tree. */
async function listMemories(args: ListArgsType, ctx: MethodContext) {
  const uri = resolveMemoryUri(args.uri, { file: false, allowRoot: true });
  const limit = args.limit ?? 1000;
  const recursive = args.recursive ?? false;
  log(ctx, "Listing OpenViking memories", { recursive, limit });
  const collected: ListedFile[] = [];
  let offset = 0;
  let truncated = false;
  let sawMore = false;
  let previousFirst: string | undefined;
  while (collected.length < limit) {
    const pageSize = Math.min(LIST_PAGE, limit - collected.length);
    const page = await requestEnvelope(ctx.globalArgs, {
      method: "GET",
      path: "/api/v1/fs/ls",
      query: {
        uri,
        recursive,
        simple: false,
        abs_limit: pageSize,
        node_limit: pageSize,
        offset,
        limit: pageSize,
      },
    }, ctx.signal);
    const items = asList(page.result);
    sawMore = page.hasMore;
    if (items.length === 0) {
      if (page.hasMore) truncated = true;
      break;
    }
    const first = textField(asRecord(items[0])?.uri);
    if (first && first === previousFirst) {
      truncated = true;
      break;
    }
    previousFirst = first ?? undefined;
    for (const item of items) {
      if (collected.length >= limit) {
        truncated = true;
        break;
      }
      const parsed = parseListed(item);
      if (parsed) collected.push(parsed);
    }
    offset += items.length;
    if (truncated || !page.hasMore) break;
  }
  if (!truncated && sawMore && collected.length >= limit) truncated = true;
  const fetchedAt = new Date().toISOString();
  const listing = ListingSchema.parse({
    uri,
    count: collected.length,
    truncated,
    fetchedAt,
  });
  const files = collected.map((file) => ({
    name: instanceKey("file", file.uri),
    data: FileSchema.parse({
      ...file,
      parentUri: parentOf(file.uri),
      truncated,
      fetchedAt,
    }),
  }));
  const handles = [];
  handles.push(await ctx.writeResource("listing", "latest", data(listing)));
  for (const file of files) {
    handles.push(await ctx.writeResource("file", file.name, data(file.data)));
  }
  log(ctx, "Listed OpenViking memories", {
    count: collected.length,
    truncated,
  });
  return { dataHandles: handles };
}

/** Read one memory file. */
async function readMemory(args: ReadArgsType, ctx: MethodContext) {
  const uri = resolveMemoryUri(args.uri, { file: true, allowRoot: false });
  log(ctx, "Reading an OpenViking memory", { uri });
  const content = await requestResult(ctx.globalArgs, {
    method: "GET",
    path: "/api/v1/content/read",
    query: { uri, offset: 0, limit: -1 },
  }, ctx.signal);
  if (typeof content !== "string") {
    throw new Error(
      `OpenViking /api/v1/content/read did not return text for ${uri}`,
    );
  }
  const handle = await ctx.writeResource(
    "document",
    instanceKey("document", uri),
    data(
      DocumentSchema.parse({
        uri,
        content,
        fetchedAt: new Date().toISOString(),
      }),
    ),
  );
  log(ctx, "Read an OpenViking memory", { bytes: content.length });
  return { dataHandles: [handle] };
}

/** Write one memory file and wait until OpenViking has indexed it. */
async function remember(args: RememberArgsType, ctx: MethodContext) {
  const uri = resolveMemoryUri(args.path, { file: true, allowRoot: false });
  const mode = args.mode ?? "replace";
  log(ctx, "Writing an OpenViking memory", { uri, mode });
  const result = asRecord(
    await requestResult(ctx.globalArgs, {
      method: "POST",
      path: "/api/v1/content/write",
      body: {
        uri,
        content: args.content,
        mode,
        wait: true,
      },
    }, ctx.signal),
  );
  const written = textField(result?.uri) ?? uri;
  const handle = await ctx.writeResource(
    "memoryWrite",
    instanceKey("write", written),
    data(MemoryWriteSchema.parse({
      uri: written,
      mode,
      writtenBytes: intField(result?.written_bytes) ??
        new TextEncoder().encode(args.content).length,
      contentUpdated: boolField(result?.content_updated) ?? true,
      semanticStatus: textField(result?.semantic_status) ?? "unknown",
      vectorStatus: textField(result?.vector_status) ?? "unknown",
      fetchedAt: new Date().toISOString(),
    })),
  );
  log(ctx, "Wrote an OpenViking memory", {
    semanticStatus: textField(result?.semantic_status) ?? "unknown",
    vectorStatus: textField(result?.vector_status) ?? "unknown",
  });
  return { dataHandles: [handle] };
}

/** Delete one memory file, or a directory when recursive is set. */
async function forget(args: ForgetArgsType, ctx: MethodContext) {
  const uri = resolveMemoryUri(args.path, { file: false, allowRoot: false });
  const recursive = args.recursive ?? false;
  const directory = !/\.(md|txt)$/i.test(uri);
  if (directory && !recursive) {
    throw new Error(
      "Pass recursive=true to delete a memory directory. The memories root cannot be deleted.",
    );
  }
  log(ctx, "Deleting an OpenViking memory", { uri, recursive });
  let alreadyGone = false;
  try {
    await requestResult(ctx.globalArgs, {
      method: "DELETE",
      path: "/api/v1/fs",
      query: { uri, recursive },
    }, ctx.signal);
  } catch (error) {
    if (!(error instanceof VikingHttpError) || error.status !== 404) {
      throw error;
    }
    alreadyGone = true;
  }
  const handle = await ctx.writeResource(
    "deletion",
    instanceKey("delete", uri),
    data(DeletionSchema.parse({
      uri,
      recursive,
      fetchedAt: new Date().toISOString(),
    })),
  );
  log(ctx, "Deleted an OpenViking memory", { recursive, alreadyGone });
  return { dataHandles: [handle] };
}

/** Create or reuse a session and append conversation turns. */
async function record(args: RecordArgsType, ctx: MethodContext) {
  log(ctx, "Recording OpenViking session messages", {
    turns: args.messages.length,
  });
  let sessionId = args.sessionId;
  let uri = sessionId ? `viking://~/sessions/${sessionId}` : "";
  try {
    if (!sessionId) {
      const created = asRecord(
        await requestResult(ctx.globalArgs, {
          method: "POST",
          path: "/api/v1/sessions",
          body: {},
        }, ctx.signal),
      );
      sessionId = textField(created?.session_id) ?? undefined;
      if (!sessionId || !IdSchema.safeParse(sessionId).success) {
        throw new Error("OpenViking did not return a session id");
      }
      uri = textField(created?.uri) ?? `viking://~/sessions/${sessionId}`;
    }
    await requestResult(ctx.globalArgs, {
      method: "POST",
      path: `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/batch`,
      body: {
        messages: args.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      },
    }, ctx.signal);
    const handle = await ctx.writeResource(
      "session",
      `session-${sessionId}`,
      data(SessionSchema.parse({
        sessionId,
        uri,
        added: args.messages.length,
        fetchedAt: new Date().toISOString(),
      })),
    );
    log(ctx, "Recorded OpenViking session messages", {
      added: args.messages.length,
    });
    return { dataHandles: [handle] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (sessionId && !args.sessionId) {
      throw new Error(
        `${message} Session ${sessionId} was created. Pass that sessionId to record if the messages were not added, or to commit if they were.`,
      );
    }
    throw error;
  }
}

/** Archive a session so OpenViking can extract long-term memories. */
async function commit(args: CommitArgsType, ctx: MethodContext) {
  log(ctx, "Committing an OpenViking session");
  const result = asRecord(
    await requestResult(ctx.globalArgs, {
      method: "POST",
      path: `/api/v1/sessions/${encodeURIComponent(args.sessionId)}/commit`,
      body: {},
    }, ctx.signal),
  ) ?? {};
  const fetchedAt = new Date().toISOString();
  const extraction = extractionRecord(args.sessionId, result, fetchedAt);
  const handle = await ctx.writeResource(
    "extraction",
    extractionName(args.sessionId, extraction.taskId),
    data(extraction),
  );
  log(ctx, "Committed an OpenViking session", {
    status: extraction.status,
    archived: extraction.archived,
  });
  return { dataHandles: [handle] };
}

/** Read an extraction task started by commit. */
async function extraction(args: ExtractionArgsType, ctx: MethodContext) {
  log(ctx, "Reading an OpenViking extraction task");
  const result = asRecord(
    await requestResult(ctx.globalArgs, {
      method: "GET",
      path: `/api/v1/tasks/${encodeURIComponent(args.taskId)}`,
    }, ctx.signal),
  ) ?? {};
  const fetchedAt = new Date().toISOString();
  const record = extractionRecord(args.sessionId, {
    ...result,
    task_id: textField(result.task_id) ?? args.taskId,
  }, fetchedAt);
  const handle = await ctx.writeResource(
    "extraction",
    extractionName(args.sessionId, record.taskId),
    data(record),
  );
  log(ctx, "Read an OpenViking extraction task", { status: record.status });
  return { dataHandles: [handle] };
}

/** OpenViking memory behavior. */
export const behavior = {
  type: "@jamesakeech/viking-memory",
  version: "2026.12.16.4",
  upgrades: [{
    toVersion: "2026.12.16.2",
    description:
      "Correct search truncation and listed parent paths. Global arguments are unchanged.",
    upgradeAttributes: (old: Record<string, unknown>) => old,
  }, {
    toVersion: "2026.12.16.3",
    description:
      "Recall honors limit unless purpose is set. Global arguments are unchanged.",
    upgradeAttributes: (old: Record<string, unknown>) => old,
  }, {
    toVersion: "2026.12.16.4",
    description:
      "Allow spaces in memory file names. Global arguments are unchanged.",
    upgradeAttributes: (old: Record<string, unknown>) => old,
  }],
  globalArguments: GlobalArgsSchema,
  resources: {
    recall: {
      ...resource,
      description: "Latest injection-ready memory block",
      schema: RecallSchema,
    },
    passage: {
      ...resource,
      description: "One memory included in the latest recall",
      schema: PassageSchema,
    },
    searchRun: {
      ...resource,
      description: "Totals for the latest memory search",
      schema: SearchRunSchema,
    },
    hit: {
      ...resource,
      description: "One ranked memory hit from the latest search",
      schema: HitSchema,
    },
    listing: {
      ...resource,
      description: "Roll-up of the latest memories listing",
      schema: ListingSchema,
    },
    file: {
      ...resource,
      description: "One file or directory in the memories tree",
      schema: FileSchema,
    },
    document: {
      ...resource,
      description: "Full text of one memory file",
      schema: DocumentSchema,
    },
    memoryWrite: {
      ...resource,
      description: "Receipt for a memory file written and indexed",
      schema: MemoryWriteSchema,
    },
    deletion: {
      ...resource,
      description: "Receipt for a deleted memory file or directory",
      schema: DeletionSchema,
    },
    session: {
      ...resource,
      description: "Session that holds turns waiting for commit",
      schema: SessionSchema,
    },
    extraction: {
      ...resource,
      description: "Commit result or the extraction task that follows it",
      schema: ExtractionSchema,
    },
  },
  checks: {
    reachable: {
      description:
        "OpenViking /ready succeeds and the API key can list viking://~/memories",
      labels: ["live"],
      execute: reachable,
    },
  },
  methods: {
    recall: {
      description:
        "Assemble long-term memories into one block. Stored as recall latest, plus one passage per memory.",
      arguments: RecallArgs,
      execute: recall,
    },
    search: {
      description:
        "Rank memories matching a query. Uses find unless sessionId is set, then list-mode search.",
      arguments: SearchArgs,
      execute: search,
    },
    list: {
      description:
        "List the memories tree. Dotfiles such as .abstract.md are skipped. Stored as listing latest and one file per entry.",
      arguments: ListArgs,
      execute: listMemories,
    },
    read: {
      description: "Read the full text of one memory file.",
      arguments: ReadArgs,
      execute: readMemory,
    },
    remember: {
      description:
        "Write a .md or .txt file under viking://~/memories and wait until it is indexed.",
      arguments: RememberArgs,
      execute: remember,
    },
    forget: {
      description:
        "Delete a memory file, or a directory when recursive is true. The memories root is refused.",
      arguments: ForgetArgs,
      execute: forget,
    },
    record: {
      description:
        "Append conversation turns to a new or existing OpenViking session.",
      arguments: RecordArgs,
      execute: record,
    },
    commit: {
      description:
        "Archive a session and start memory extraction. Poll extraction with the returned taskId.",
      arguments: CommitArgs,
      execute: commit,
    },
    extraction: {
      description: "Read the status of a memory extraction task.",
      arguments: ExtractionArgs,
      execute: extraction,
    },
  },
};
