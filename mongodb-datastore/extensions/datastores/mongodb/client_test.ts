import { assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import {
  clientAppName,
  clientCacheKey,
  resolvedAuthSource,
} from "./client.ts";
import { ConfigSchema, type MongoDatastoreConfig } from "./config.ts";

function cfg(overrides: Record<string, unknown> = {}): MongoDatastoreConfig {
  return ConfigSchema.parse({
    uri: "mongodb://mongo.example.com:27017/?replicaSet=rs0",
    username: "svc-swamp",
    namespace: "example",
    ...overrides,
  });
}

Deno.test("cache key ignores tenant and namespace", () => {
  // Tenant and namespace select collections, not connections. Keying on them
  // would open a second pool per namespace for no reason.
  assertEquals(
    clientCacheKey(cfg({ namespace: "a", tenantId: "x" }), "/repo"),
    clientCacheKey(cfg({ namespace: "b", tenantId: "y" }), "/repo"),
  );
});

Deno.test("cache key separates clusters, credentials, databases, repos", () => {
  const base = clientCacheKey(cfg(), "/repo");
  for (
    const [label, other] of [
      [
        "uri",
        clientCacheKey(
          cfg({ uri: "mongodb://other.example.com:27017" }),
          "/repo",
        ),
      ],
      ["username", clientCacheKey(cfg({ username: "someone" }), "/repo")],
      ["database", clientCacheKey(cfg({ database: "other" }), "/repo")],
      ["repoDir", clientCacheKey(cfg(), "/other-repo")],
    ] as const
  ) {
    assertNotEquals(base, other, `${label} must not collide`);
  }
});

Deno.test("cache key uses a NUL separator and splits into four parts", () => {
  const key = clientCacheKey(cfg(), "/repo");
  assertEquals(key.includes("\u0000"), true);
  assertEquals(key.split("\u0000").length, 4);
});

Deno.test("cache key does not collide when concatenated fields match", () => {
  // With an empty separator these concatenate identically:
  // mongodb://a.example + bb  vs  mongodb://a.exampleb + b
  const a = clientCacheKey(
    cfg({ uri: "mongodb://a.example", username: "bb" }),
    "/repo",
  );
  const b = clientCacheKey(
    cfg({ uri: "mongodb://a.exampleb", username: "b" }),
    "/repo",
  );
  assertNotEquals(a, b);
});

Deno.test("app name identifies tenant, namespace, and process", () => {
  const name = clientAppName(cfg({ tenantId: "keeb", namespace: "media" }));
  assertEquals(name, `swamp:keeb/media#${Deno.pid}`);
});

Deno.test("app name stays within mongodb's 128-byte limit", () => {
  const name = clientAppName(cfg({ namespace: "n".repeat(200) }));
  assertEquals(name.length, 128);
});

Deno.test("resolvedAuthSource honors authSource on the URI", () => {
  assertEquals(
    resolvedAuthSource(
      "mongodb://mongo.example.com:27017/?replicaSet=rs0&authSource=otherdb",
    ),
    "otherdb",
  );
});

Deno.test("resolvedAuthSource defaults to admin when the URI omits it", () => {
  assertEquals(
    resolvedAuthSource("mongodb://mongo.example.com:27017/?replicaSet=rs0"),
    "admin",
  );
});

Deno.test("resolvedAuthSource works for mongodb+srv URIs", () => {
  assertEquals(
    resolvedAuthSource("mongodb+srv://cluster.example.net/?authSource=users"),
    "users",
  );
});

Deno.test("pool bounds default to something smaller than the driver's", () => {
  const c = cfg();
  assertEquals(c.maxPoolSize, 20);
  assertEquals(c.maxIdleTimeMS, 60_000);
  assertEquals(cfg({ maxPoolSize: 5 }).maxPoolSize, 5);
});
