/**
 * Unit tests for @jamesakeech/viking-memory.
 *
 * Fetch is stubbed. No OpenViking server is required.
 *
 * @module
 */
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { behavior } from "./viking_memory.ts";

// deno-lint-ignore no-explicit-any
const methods = behavior.methods as any;
// deno-lint-ignore no-explicit-any
const checks = behavior.checks as any;

const GLOBAL = {
  baseUrl: "http://127.0.0.1:1933/",
  apiKey: "super-secret-key",
  timeoutSeconds: 5,
};

type Seen = {
  method: string;
  url: string;
  body: unknown;
  authorization: string | null;
  apiKey: string | null;
  account: string | null;
};

type Route = { status?: number; json?: unknown; text?: string };

function install(
  route: (seen: Seen) => Route,
): { calls: Seen[]; restore: () => void } {
  const calls: Seen[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    let body: unknown;
    if (typeof init?.body === "string" && init.body.length > 0) {
      body = JSON.parse(init.body);
    }
    const seen: Seen = {
      method,
      url,
      body,
      authorization: headers.get("Authorization"),
      apiKey: headers.get("X-API-Key"),
      account: headers.get("X-OpenViking-Account"),
    };
    calls.push(seen);
    const result = route(seen);
    const status = result.status ?? 200;
    const payload = result.text ?? JSON.stringify(result.json ?? { status: "ok", result: null });
    return Promise.resolve(new Response(payload, {
      status,
      headers: { "content-type": "application/json" },
    }));
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function withFetch(route: (seen: Seen) => Route, fn: (calls: Seen[]) => Promise<void>) {
  const stub = install(route);
  try {
    await fn(stub.calls);
  } finally {
    stub.restore();
  }
}

function ok(result: unknown, extra: Record<string, unknown> = {}): Route {
  return { json: { status: "ok", result, ...extra } };
}

Deno.test("recall asks for a memory context block and stores passages", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    assertEquals(seen.method, "POST");
    assertStringIncludes(seen.url, "/api/v1/search/search");
    const body = seen.body as Record<string, unknown>;
    assertEquals(body.mode, "context");
    assertEquals(body.context_type, "memory");
    assertEquals(body.limit, 10);
    assertEquals("purpose" in body, false);
    assertEquals("target_uri" in body, false);
    assertEquals(seen.authorization, "Bearer super-secret-key");
    assertEquals(seen.apiKey, "super-secret-key");
    return ok({
      entries: [{
        uri: "viking://user/me/memories/preferences/coffee.md",
        category: "preferences",
        score: 0.8,
        detail: "abstract",
        text: "Takes coffee black.",
        origin: "self",
      }],
      rendered: "<memory>Takes coffee black.</memory>",
      digest: "",
      stats: { candidates: 4, returned: 1, dropped: 3, used_tokens: 40, max_tokens: 1600 },
    });
  }, async () => {
    await methods.recall.execute({ query: "coffee" }, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 2);
  assertEquals(written[0].specName, "recall");
  assertEquals(written[0].name, "latest");
  assertEquals(written[0].data.truncated, true);
  assertEquals(written[0].data.purpose, null);
  assertEquals(written[0].data.dropped, 3);
  assertEquals(written[0].data.rendered, "<memory>Takes coffee black.</memory>");
  assertEquals(written[1].specName, "passage");
  assertEquals(written[1].data.category, "preferences");
  assertEquals(written[1].data.text, "Takes coffee black.");
  assertEquals(written[1].data.truncated, true);
});

Deno.test("recall sends purpose only when asked", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    const body = seen.body as Record<string, unknown>;
    assertEquals(body.purpose, "chat");
    return ok({ entries: [], rendered: "", digest: "", stats: {} });
  }, async () => {
    await methods.recall.execute({ query: "coffee", purpose: "chat", limit: 4 }, context);
  });
  assertEquals(getWrittenResources()[0].data.purpose, "chat");
});

Deno.test("search without a session uses find and scoped memories", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    assertStringIncludes(seen.url, "/api/v1/search/find");
    const body = seen.body as Record<string, unknown>;
    assertEquals(body.target_uri, "viking://~/memories/preferences");
    assertEquals(body.context_type, "memory");
    assertEquals("mode" in body, false);
    return ok({
      memories: [{
        uri: "viking://user/me/memories/preferences/coffee.md",
        context_type: "memory",
        score: 0.4,
        level: 2,
        abstract: "Takes coffee black.",
        category: "preferences",
      }],
      resources: [{
        uri: "viking://resources/docs/coffee.md",
        context_type: "resource",
        score: 0.9,
      }],
      skills: [],
      total: 3,
    });
  }, async () => {
    await methods.search.execute({
      query: "coffee",
      targetUri: "preferences",
      limit: 10,
    }, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 2);
  assertEquals(written[0].specName, "searchRun");
  assertEquals(written[0].data.total, 3);
  assertEquals(written[0].data.returned, 1);
  assertEquals(written[0].data.truncated, false);
  assertEquals(written[1].specName, "hit");
  assertEquals(written[1].data.uri, "viking://user/me/memories/preferences/coffee.md");
  assertEquals(written[1].data.abstract, "Takes coffee black.");
});

Deno.test("search keeps only the requested number of memory hits", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch(() =>
    ok({
      memories: [
        { uri: "viking://user/me/memories/a.md", context_type: "memory", score: 0.9, abstract: "a" },
        { uri: "viking://user/me/memories/b.md", context_type: "memory", score: 0.2, abstract: "b" },
      ],
      resources: [],
      skills: [],
      total: 2,
    }), async () => {
    await methods.search.execute({ query: "notes", limit: 1 }, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 2);
  assertEquals(written[0].data.returned, 1);
  assertEquals(written[0].data.truncated, true);
  assertEquals(written[1].data.uri, "viking://user/me/memories/a.md");
});

Deno.test("search with a session uses list mode", async () => {
  const { context } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    assertStringIncludes(seen.url, "/api/v1/search/search");
    const body = seen.body as Record<string, unknown>;
    assertEquals(body.mode, "list");
    assertEquals(body.session_id, "chat1");
    return ok({ memories: [], resources: [], skills: [], total: 0 });
  }, async () => {
    await methods.search.execute({
      query: "coffee",
      sessionId: "chat1",
    }, context);
  });
});

Deno.test("list pages until the cap and skips dotfiles", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    const url = new URL(seen.url);
    assertEquals(url.pathname, "/api/v1/fs/ls");
    assertEquals(url.searchParams.get("uri"), "viking://~/memories");
    const offset = url.searchParams.get("offset");
    if (offset === "0") {
      return ok([
        { name: ".abstract.md", uri: "viking://user/me/memories/.abstract.md", isDir: false, size: 10 },
        { name: "coffee.md", uri: "viking://user/me/memories/preferences/coffee.md", isDir: false, size: 20 },
      ], { has_more: true });
    }
    return ok([
      { name: "japan.md", uri: "viking://user/me/memories/events/japan.md", isDir: false, size: 30 },
    ], { has_more: true });
  }, async () => {
    await methods.list.execute({ limit: 1, recursive: false }, context);
  });
  const written = getWrittenResources();
  assertEquals(written[0].specName, "listing");
  assertEquals(written[0].data.count, 1);
  assertEquals(written[0].data.truncated, true);
  assertEquals(written.length, 2);
  assertEquals(written[1].data.name, "coffee.md");
  assertEquals(
    written[1].data.parentUri,
    "viking://user/me/memories/preferences",
  );
  assertEquals(written[1].data.truncated, true);
});

Deno.test("read stores the file text", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    const url = new URL(seen.url);
    assertEquals(url.pathname, "/api/v1/content/read");
    assertEquals(url.searchParams.get("uri"), "viking://~/memories/preferences/coffee.md");
    return ok("Takes coffee black.");
  }, async () => {
    await methods.read.execute({ uri: "preferences/coffee.md" }, context);
  });
  assertEquals(getWrittenResources()[0].data.content, "Takes coffee black.");
});

Deno.test("remember waits for indexing and rejects paths outside memories", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    const body = seen.body as Record<string, unknown>;
    assertEquals(body.uri, "viking://~/memories/preferences/coffee.md");
    assertEquals(body.mode, "replace");
    assertEquals(body.wait, true);
    assertEquals(body.content, "Takes coffee black.");
    return ok({
      uri: "viking://user/me/memories/preferences/coffee.md",
      mode: "replace",
      written_bytes: 19,
      content_updated: true,
      semantic_status: "complete",
      vector_status: "complete",
    });
  }, async () => {
    await methods.remember.execute({
      path: "preferences/coffee.md",
      content: "Takes coffee black.",
    }, context);
  });
  const written = getWrittenResources()[0];
  assertEquals(written.specName, "memoryWrite");
  assertEquals(written.data.semanticStatus, "complete");
  assertEquals(written.data.vectorStatus, "complete");
  assertEquals(written.data.writtenBytes, 19);

  const spaced = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    const body = seen.body as Record<string, unknown>;
    assertEquals(body.uri, "viking://~/memories/events/japan trip.md");
    return ok({
      uri: "viking://user/me/memories/events/japan trip.md",
      mode: "replace",
      written_bytes: 4,
      content_updated: true,
      semantic_status: "complete",
      vector_status: "complete",
    });
  }, async () => {
    await methods.remember.execute({
      path: "events/japan trip.md",
      content: "Trip",
    }, spaced.context);
  });
  assertEquals(
    spaced.getWrittenResources()[0].data.uri,
    "viking://user/me/memories/events/japan trip.md",
  );

  await assertRejects(
    () => methods.remember.execute({ path: "../secrets.md", content: "no" }, context),
    Error,
    "memories",
  );
  await assertRejects(
    () => methods.remember.execute({ path: "events/ /note.md", content: "no" }, context),
    Error,
    "memories",
  );
  await assertRejects(
    () =>
      methods.remember.execute({
        path: "viking://resources/docs/note.md",
        content: "no",
      }, context),
    Error,
    "memories",
  );
});

Deno.test("forget refuses the memories root and a directory without recursive", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await assertRejects(
    () => methods.forget.execute({ path: "viking://~/memories" }, context),
    Error,
    "memories root",
  );
  await assertRejects(
    () => methods.forget.execute({ path: "preferences" }, context),
    Error,
    "recursive=true",
  );
  await withFetch((seen) => {
    const url = new URL(seen.url);
    assertEquals(seen.method, "DELETE");
    assertEquals(url.pathname, "/api/v1/fs");
    assertEquals(url.searchParams.get("uri"), "viking://~/memories/preferences/coffee.md");
    assertEquals(url.searchParams.get("recursive"), "false");
    return ok({ status: "ok" });
  }, async () => {
    await methods.forget.execute({ path: "preferences/coffee.md" }, context);
  });
  assertEquals(getWrittenResources()[0].specName, "deletion");
  assertEquals(getWrittenResources()[0].data.recursive, false);

  const gone = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch(() => ({
    status: 404,
    json: { status: "error", error: { code: "NOT_FOUND", message: "missing" } },
  }), async () => {
    await methods.forget.execute({ path: "preferences/coffee.md" }, gone.context);
  });
  assertEquals(gone.getWrittenResources()[0].specName, "deletion");
  assertEquals(gone.getWrittenResources()[0].data.uri, "viking://~/memories/preferences/coffee.md");
});

Deno.test("record creates a session and appends messages", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    if (seen.url.endsWith("/api/v1/sessions")) {
      return ok({
        session_id: "sess1",
        uri: "viking://user/me/sessions/sess1",
      });
    }
    assertStringIncludes(seen.url, "/api/v1/sessions/sess1/messages/batch");
    const body = seen.body as { messages: Array<{ role: string; content: string }> };
    assertEquals(body.messages.length, 2);
    assertEquals(body.messages[0].role, "user");
    return ok({ accepted: 2 });
  }, async () => {
    await methods.record.execute({
      messages: [
        { role: "user", content: "I am in Japan until 20 Dec." },
        { role: "assistant", content: "Noted." },
      ],
    }, context);
  });
  const written = getWrittenResources()[0];
  assertEquals(written.specName, "session");
  assertEquals(written.name, "session-sess1");
  assertEquals(written.data.uri, "viking://user/me/sessions/sess1");
  assertEquals(written.data.added, 2);
});

Deno.test("commit stores the task and extraction reads it", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch(() =>
    ok({
      session_id: "sess1",
      status: "accepted",
      task_id: "task1",
      archive_uri: "viking://user/me/sessions/sess1/history/archive_001",
      archived: true,
    }), async () => {
    await methods.commit.execute({ sessionId: "sess1" }, context);
  });
  assertEquals(getWrittenResources()[0].name, "task-task1");
  assertEquals(getWrittenResources()[0].data.status, "accepted");
  assertEquals(getWrittenResources()[0].data.archived, true);
  assertEquals(getWrittenResources()[0].data.memories, null);

  const polled = createModelTestContext({ globalArgs: GLOBAL });
  await withFetch((seen) => {
    assertStringIncludes(seen.url, "/api/v1/tasks/task1");
    return ok({
      task_id: "task1",
      status: "completed",
      result: { memories_extracted: { events: 1, preferences: 2 } },
    });
  }, async () => {
    await methods.extraction.execute({ sessionId: "sess1", taskId: "task1" }, polled.context);
  });
  const extraction = polled.getWrittenResources()[0];
  assertEquals(extraction.name, "task-task1");
  assertEquals(extraction.data.status, "completed");
  assertEquals(extraction.data.memories, "events=1, preferences=2");
});

Deno.test("errors redact the API key and name transient failures", async () => {
  const { context } = createModelTestContext({
    globalArgs: { ...GLOBAL, account: "home" },
  });
  await withFetch((seen) => {
    assertEquals(seen.account, "home");
    return {
      status: 503,
      json: {
        status: "error",
        error: { code: "UNAVAILABLE", message: "down super-secret-key" },
      },
    };
  }, async () => {
    const error = await assertRejects(
      () => methods.read.execute({ uri: "preferences/coffee.md" }, context),
      Error,
      "transient, HTTP 503",
    );
    assertStringIncludes(error.message, "[REDACTED]");
    assertEquals(error.message.includes("super-secret-key"), false);
  });
});

Deno.test("reachable passes only when ready and the key can list memories", async () => {
  await withFetch((seen) => {
    if (seen.url.endsWith("/ready")) return ok({ status: "ready" });
    return ok([]);
  }, async () => {
    const result = await checks.reachable.execute({ globalArgs: GLOBAL });
    assertEquals(result.pass, true);
  });
  await withFetch(() => ({
    status: 401,
    json: { status: "error", error: { message: "bad key super-secret-key" } },
  }), async () => {
    const result = await checks.reachable.execute({ globalArgs: GLOBAL });
    assertEquals(result.pass, false);
    assertStringIncludes(result.errors[0], "[REDACTED]");
    assertEquals(result.errors[0].includes("super-secret-key"), false);
  });
  await withFetch((seen) => {
    if (seen.url.endsWith("/ready")) return ok({ status: "ready" });
    return {
      status: 404,
      json: { status: "error", error: { code: "NOT_FOUND", message: "missing" } },
    };
  }, async () => {
    const result = await checks.reachable.execute({ globalArgs: GLOBAL });
    assertEquals(result.pass, true);
  });
});
