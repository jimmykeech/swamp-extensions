import { assertEquals } from "jsr:@std/assert@1";
import {
  blobSweepSkipReason,
  datastoreHost,
  isMissingNamespace,
  model,
  namespaceFromCollection,
} from "./maintenance.ts";

Deno.test("datastoreHost never leaks credentials embedded in the URI", () => {
  // The whole point: a URI may carry user:pass@, and this string is logged.
  assertEquals(
    datastoreHost(
      "mongodb://alice:hunter2@db.example.com:27017/?replicaSet=rs0",
    ),
    "db.example.com:27017",
  );
  assertEquals(
    datastoreHost("mongodb+srv://svc:p%40ss@cluster.example.net/admin"),
    "cluster.example.net",
  );
  // A raw `@` in the password is not the userinfo delimiter; the last `@`
  // in the authority is.
  assertEquals(
    datastoreHost(
      "mongodb://user:p@ssword@db.example.com:27017/?replicaSet=rs0",
    ),
    "db.example.com:27017",
  );
  // No userinfo, no scheme, trailing query — all still reduce to host[:port].
  assertEquals(
    datastoreHost("mongodb://db.example.com:27017/?replicaSet=rs0"),
    "db.example.com:27017",
  );
  assertEquals(datastoreHost("db.example.com"), "db.example.com");
  assertEquals(datastoreHost(""), "unknown");
});

Deno.test("namespaceFromCollection extracts the namespace for the right tenant", () => {
  assertEquals(
    namespaceFromCollection("t_keeb_r_proxmox-manager_paths", "keeb"),
    "proxmox-manager",
  );
  assertEquals(
    namespaceFromCollection("t_keeb_r_proxmox-manager_blobs", "keeb"),
    "proxmox-manager",
  );
  assertEquals(
    namespaceFromCollection("t_keeb_r_proxmox-manager_locks", "keeb"),
    "proxmox-manager",
  );
  // Namespaces may contain underscores and hyphens; the suffix is what anchors.
  assertEquals(
    namespaceFromCollection("t_keeb_r_my_repo-2_paths", "keeb"),
    "my_repo-2",
  );
});

Deno.test("namespaceFromCollection ignores other tenants and foreign collections", () => {
  // Sweeping another tenant's data would be a cross-tenant breach.
  assertEquals(
    namespaceFromCollection("t_other_r_proxmox-manager_paths", "keeb"),
    null,
  );
  // Legacy GridFS leftovers and unrelated collections are not namespaces.
  assertEquals(
    namespaceFromCollection("t_keeb_r_bog-demo_fs.chunks", "keeb"),
    null,
  );
  assertEquals(namespaceFromCollection("system.views", "keeb"), null);
  assertEquals(namespaceFromCollection("", "keeb"), null);
});

Deno.test("model declares the expected surface", () => {
  assertEquals(model.type, "@jamesakeech/mongodb-datastore/maintenance");
  assertEquals(Object.keys(model.methods).sort(), [
    "compact",
    "inventory",
    "sweep",
  ]);
  // compact writes its own spec rather than reusing `inventory` with zeroed
  // fields — placeholder writes are exactly what the schema-conformance check
  // exists to catch.
  assertEquals(Object.keys(model.resources).sort(), [
    "compaction",
    "inventory",
    "sweep",
  ]);
  // Both specs must bound their own retention, or the maintenance model
  // becomes the thing that needs maintaining.
  for (const spec of Object.values(model.resources)) {
    assertEquals(spec.lifetime, "infinite");
    assertEquals(spec.garbageCollection, 30);
  }
});

Deno.test("sweep defaults to a dry run", () => {
  // Deleting is opt-in; a bare `model method run ... sweep` must not destroy.
  const parsed = model.methods.sweep.arguments.parse({});
  assertEquals(parsed.dryRun, true);
  assertEquals(parsed.skipBlobs, false);
  assertEquals(parsed.graceMinutes, 60);
  assertEquals(parsed.tombstoneDays, 30);
  assertEquals(parsed.namespaces, []);
});

Deno.test("isMissingNamespace is true only for MongoDB code 26", () => {
  // NamespaceNotFound — the collection does not exist, so inventory may
  // treat it as empty. A network failure and CommandNotFound (59) must
  // not look like that.
  assertEquals(isMissingNamespace({ code: 26 }), true);
  assertEquals(isMissingNamespace(new Error("connect ECONNREFUSED")), false);
  assertEquals(isMissingNamespace({ code: 59 }), false);
});

Deno.test("probe error skips the blob sweep", () => {
  assertEquals(
    blobSweepSkipReason({
      probeError: true,
      lastUpdatedAt: undefined,
      nowMs: Date.now(),
      activeIdleHours: 24,
      hasCreatedAtBlobs: false,
    }),
    "activity probe failed",
  );
});

Deno.test("successful empty probe does not count as a probe failure", () => {
  // No rows means no recent writer, not a failed probe — the sweep may run.
  assertEquals(
    blobSweepSkipReason({
      probeError: false,
      lastUpdatedAt: undefined,
      nowMs: Date.now(),
      activeIdleHours: 24,
      hasCreatedAtBlobs: false,
    }),
    null,
  );
});

Deno.test("recent updatedAt with no createdAt blobs still skips", () => {
  const nowMs = Date.UTC(2026, 11, 13, 15, 0, 0);
  assertEquals(
    blobSweepSkipReason({
      probeError: false,
      lastUpdatedAt: new Date(nowMs - 3_600_000),
      nowMs,
      activeIdleHours: 24,
      hasCreatedAtBlobs: false,
    }),
    "namespace active (1.0h idle) and no blob carries createdAt",
  );
});
