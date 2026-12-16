import { z } from "npm:zod@4";
import { MongoClient } from "npm:mongodb@7.9.0";
import {
  type BlobDocLike,
  type PathDocLike,
  sweepOrphanBlobs,
  sweepTombstones,
} from "./sweeps.ts";

// Maintenance surface for @jamesakeech/mongodb-datastore, exposed as model methods so
// it composes into swamp workflows.
//
// A DatastoreProvider has no method surface — it implements createLock /
// createSyncService / etc. for swamp core, and nothing a workflow can call.
// That left reclamation as a CLI-only concern, which is the wrong shape for
// work that should run on a schedule alongside the rest of a repo's
// automation. This model closes that gap.
//
// The sweep functions live in ./sweeps.ts rather than under
// ../datastores/mongodb/ because packaging only ships each declared entry
// point's transitive import graph. The datastore entry is mod.ts, which never
// imports the sweeps, so a cross-directory import from here resolved fine
// locally and then broke in the published tarball.
//
// Every method fans out over namespaces internally rather than expecting the
// caller to loop. Looping `swamp model method run` against one model
// serializes on that model's lock and is the documented way to cause timeouts.

const GlobalArgsSchema = z.object({
  uri: z.string().describe(
    "MongoDB URI for the cluster backing the datastore (no auth baked in)",
  ),
  username: z.string().describe("MongoDB username"),
  password: z.string().meta({ sensitive: true }).describe(
    "MongoDB password — supply a vault reference, never a literal",
  ),
  database: z.string().default("swamp").describe(
    "Database shared by all tenants/repos",
  ),
  tenantId: z.string().default("default").describe(
    "Tenant identifier; the collection prefix is t_<tenantId>_r_<namespace>",
  ),
});

const NamespaceStatsSchema = z.object({
  namespace: z.string(),
  livePaths: z.number(),
  tombstones: z.number(),
  blobs: z.number(),
  storageBytes: z.number(),
  reusableBytes: z.number(),
  lastWriteAt: z.union([z.string(), z.null()]),
  idleDays: z.union([z.number(), z.null()]),
});

// `bytesReclaimed` is a lower bound, not an exact figure: storageSize is read
// immediately after `compact` returns, and WiredTiger updates it on its own
// checkpoint schedule. A pass that genuinely freed space can therefore report
// 0 here while a later `inventory` shows the smaller collection. Treat it as
// "at least this much"; `inventory.reusableBytes` dropping is the real signal.
const CompactionSchema = z.object({
  namespace: z.string(),
  collectionsCompacted: z.number(),
  storageBytesBefore: z.number(),
  storageBytesAfter: z.number(),
  bytesReclaimed: z.number(),
  compactedAt: z.string(),
});

const SweepResultSchema = z.object({
  namespace: z.string(),
  dryRun: z.boolean(),
  tombstonesTotal: z.number(),
  tombstonesDeleted: z.number(),
  tombstonesKept: z.number(),
  blobsScanned: z.number(),
  orphanBlobs: z.number(),
  orphanChunks: z.number(),
  bytesReclaimed: z.number(),
  skippedTooYoung: z.number(),
  blobsSkipped: z.boolean(),
  skipReason: z.union([z.string(), z.null()]),
});

interface Ctx {
  globalArgs: Record<string, string>;
  logger: {
    info: (msg: string, props?: Record<string, unknown>) => void;
    warning: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    spec: string,
    instance: string,
    data: unknown,
  ) => Promise<unknown>;
}

/**
 * Extracts just the host[:port] from a MongoDB URI, for logging.
 *
 * A connection URI may embed credentials as `scheme://user:pass@host/...`, so
 * logging the URI would leak them. This strips the scheme and any userinfo and
 * stops at the path or query, leaving only the host.
 */
export function datastoreHost(uri: string): string {
  const withoutScheme = uri.replace(/^[a-z+]+:\/\//i, "");
  const authorityEnd = withoutScheme.search(/[/?]/);
  const authority = authorityEnd === -1
    ? withoutScheme
    : withoutScheme.slice(0, authorityEnd);
  const lastAt = authority.lastIndexOf("@");
  const host = lastAt === -1 ? authority : authority.slice(lastAt + 1);
  return host || "unknown";
}

/**
 * Pulls the namespace out of a prefixed collection name, or null if the name
 * belongs to a different tenant or is not one of this datastore's collections.
 */
export function namespaceFromCollection(
  collectionName: string,
  tenantId: string,
): string | null {
  const re = new RegExp(`^t_${tenantId}_r_(.+)_(?:paths|blobs|locks)$`);
  return collectionName.match(re)?.[1] ?? null;
}

/**
 * True only for MongoDB error code 26 (NamespaceNotFound).
 *
 * A missing collection is empty. Every other failure — network, auth,
 * CommandNotFound (59), and the rest — must surface so inventory cannot
 * store zeros that look like a real empty namespace.
 */
export function isMissingNamespace(error: unknown): boolean {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === 26;
}

/**
 * Decide whether the blob sweep should be skipped after the updatedAt probe.
 *
 * A thrown probe is a skip, not idle: treating it as "no writers" would
 * reclaim blobs (including those without createdAt) while a writer may
 * still be in flight. An empty successful probe still means no recent
 * writer. A recent writer whose blobs lack createdAt is skipped because
 * the grace window cannot protect in-flight pushes.
 */
export function blobSweepSkipReason(input: {
  probeError: boolean;
  lastUpdatedAt: Date | undefined;
  nowMs: number;
  activeIdleHours: number;
  hasCreatedAtBlobs: boolean;
}): string | null {
  if (input.probeError) return "activity probe failed";
  const idleHours = input.lastUpdatedAt
    ? (input.nowMs - input.lastUpdatedAt.getTime()) / 3_600_000
    : Infinity;
  if (idleHours < input.activeIdleHours && !input.hasCreatedAtBlobs) {
    return `namespace active (${
      idleHours.toFixed(1)
    }h idle) and no blob carries createdAt`;
  }
  return null;
}

async function withClient<T>(
  context: Ctx,
  fn: (client: MongoClient) => Promise<T>,
): Promise<T> {
  const g = context.globalArgs;
  const host = datastoreHost(g.uri);
  context.logger.info("Connecting to MongoDB {host}", { host });
  const client = new MongoClient(g.uri, {
    auth: { username: g.username, password: g.password },
    serverSelectionTimeoutMS: 15_000,
  });
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

const prefix = (tenant: string, ns: string) => `t_${tenant}_r_${ns}`;

// Namespaces present in the database, derived from collection names.
async function discoverNamespaces(
  client: MongoClient,
  database: string,
  tenantId: string,
): Promise<string[]> {
  const db = client.db(database);
  const found = new Set<string>();
  for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) {
    const ns = namespaceFromCollection(c.name, tenantId);
    if (ns !== null) found.add(ns);
  }
  return [...found].sort();
}

async function collStats(
  client: MongoClient,
  database: string,
  name: string,
): Promise<{ storage: number; reusable: number; count: number }> {
  try {
    const s = await client.db(database).command({ collStats: name });
    return {
      storage: s.storageSize ?? 0,
      reusable:
        s.wiredTiger?.["block-manager"]?.["file bytes available for reuse"] ??
          0,
      count: s.count ?? 0,
    };
  } catch (error) {
    if (isMissingNamespace(error)) {
      return { storage: 0, reusable: 0, count: 0 };
    }
    throw error;
  }
}

/**
 * Model type `@jamesakeech/mongodb-datastore/maintenance`.
 *
 * Reclamation surface for a MongoDB-backed swamp datastore, exposed as model
 * methods so it composes into workflows instead of living in a script beside
 * swamp.
 *
 * Methods (each fans out over every namespace in one execution):
 * - `inventory` — live paths, tombstones, blobs, allocated vs reusable bytes,
 *   idle days.
 * - `sweep` — prune tombstones past their grace window and delete blobs no
 *   live path references. Defaults to `dryRun: true`.
 * - `compact` — return freed space to the filesystem.
 *
 * Global arguments carry the cluster connection; `password` is marked
 * sensitive and should be a `vault.get(...)` expression, never a literal.
 */
export const model = {
  type: "@jamesakeech/mongodb-datastore/maintenance",
  version: "2026.12.13.12",
  upgrades: [{
    toVersion: "2026.12.13.1",
    description:
      "Sweep now skips blob reclamation when the activity probe fails; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.2",
    description:
      "blob inserts that exceed MongoDB's document limit now fail the push instead of being ignored; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.3",
    description:
      "A lost lock heartbeat stops renewal and clears local ownership; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.4",
    description:
      "resolveDatastorePath now surfaces mkdir failures instead of swallowing them; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.5",
    description:
      "URI logging now strips userinfo at the last @ so a password containing @ is not leaked; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.6",
    description:
      ".env loading accepts an optional export prefix; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.7",
    description:
      "The Mongo client cache key is a text \\u0000 escape so a bundler cannot drop the separator; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.8",
    description:
      "A failed updatedAt index create is retried on the next sync instead of being marked done; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.9",
    description:
      "MongoClient uses `authSource` from the URI and still defaults to admin when the URI omits it; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.10",
    description:
      "The health check falls back to isMaster when hello is not implemented; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.11",
    description:
      "Inventory no longer reports a failed count or stats query as an empty namespace; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.13.12",
    description:
      "Contributor docs now follow the current swamp rules and the stale nested datastore manifest was removed; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }],
  globalArguments: GlobalArgsSchema,
  resources: {
    inventory: {
      description:
        "Per-namespace size and activity snapshot for the datastore cluster",
      schema: NamespaceStatsSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    sweep: {
      description: "Result of a tombstone + orphaned-blob sweep",
      schema: SweepResultSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    compaction: {
      description:
        "Storage returned to the filesystem by a compact pass. bytesReclaimed is a lower bound — storageSize lags WiredTiger's checkpoint, so a pass that freed space may report 0.",
      schema: CompactionSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
  },
  methods: {
    inventory: {
      description:
        "Snapshot every namespace in the cluster: live paths, tombstones, blob count, allocated vs reusable bytes, and how long since the last write. Fans out over all namespaces in one execution.",
      arguments: z.object({
        namespaces: z.array(z.string()).default([]).describe(
          "Namespaces to inspect; empty means every namespace found",
        ),
      }),
      execute: async (
        args: { namespaces: string[] },
        context: Ctx,
      ) => {
        const { database, tenantId } = context.globalArgs;
        return await withClient(context, async (client) => {
          const targets = args.namespaces.length > 0
            ? args.namespaces
            : await discoverNamespaces(client, database, tenantId);
          context.logger.info("Inspecting {count} namespaces", {
            count: targets.length,
          });

          const db = client.db(database);
          const handles = [];
          for (const ns of targets) {
            const p = prefix(tenantId, ns);
            const paths = db.collection<PathDocLike>(`${p}_paths`);
            const pStats = await collStats(client, database, `${p}_paths`);
            const bStats = await collStats(client, database, `${p}_blobs`);

            const livePaths = await paths.countDocuments({ deletedAt: null });
            const tombstones = await paths.countDocuments({
              deletedAt: { $ne: null },
            });
            const newest = await paths.find({}).sort({ updatedAt: -1 })
              .limit(1).project({ updatedAt: 1 }).toArray();
            const last = (newest[0] as { updatedAt?: Date } | undefined)
              ?.updatedAt;

            handles.push(
              await context.writeResource("inventory", ns, {
                namespace: ns,
                livePaths,
                tombstones,
                blobs: bStats.count,
                storageBytes: pStats.storage + bStats.storage,
                reusableBytes: pStats.reusable + bStats.reusable,
                lastWriteAt: last ? last.toISOString() : null,
                idleDays: last
                  ? Number(
                    ((Date.now() - last.getTime()) / 86_400_000).toFixed(1),
                  )
                  : null,
              }),
            );
          }
          return { dataHandles: handles };
        });
      },
    },

    sweep: {
      description:
        "Prune tombstones past their grace window and delete blobs no live path references. Fans out over namespaces in one execution. Refuses to sweep blobs in a namespace written recently whose blobs predate the createdAt field, since nothing can distinguish an in-flight push there.",
      arguments: z.object({
        namespaces: z.array(z.string()).default([]).describe(
          "Namespaces to sweep; empty means every namespace found",
        ),
        dryRun: z.boolean().default(true).describe(
          "Report without deleting. Defaults true — opt in to deletion.",
        ),
        graceMinutes: z.number().default(60).describe(
          "Spare blobs created within this many minutes (in-flight pushes)",
        ),
        tombstoneDays: z.number().default(30).describe(
          "Spare tombstones deleted within this many days. Must exceed the longest gap between any peer's syncs, or a dormant peer resurrects deleted files.",
        ),
        skipBlobs: z.boolean().default(false).describe(
          "Prune tombstones only, leaving bytes for a maintenance window",
        ),
        activeIdleHours: z.number().default(24).describe(
          "A namespace written more recently than this counts as active; its blobs are swept only if they carry createdAt",
        ),
      }),
      execute: async (
        args: {
          namespaces: string[];
          dryRun: boolean;
          graceMinutes: number;
          tombstoneDays: number;
          skipBlobs: boolean;
          activeIdleHours: number;
        },
        context: Ctx,
      ) => {
        const { database, tenantId } = context.globalArgs;
        return await withClient(context, async (client) => {
          const targets = args.namespaces.length > 0
            ? args.namespaces
            : await discoverNamespaces(client, database, tenantId);
          const db = client.db(database);
          const handles = [];

          for (const ns of targets) {
            const p = prefix(tenantId, ns);
            const paths = db.collection<PathDocLike>(`${p}_paths`);
            const blobs = db.collection<BlobDocLike>(`${p}_blobs`);

            context.logger.info("Sweeping {namespace}", { namespace: ns });

            const tomb = await sweepTombstones(paths, {
              dryRun: args.dryRun,
              graceMs: args.tombstoneDays * 86_400_000,
            });

            // Decide whether the blob sweep is safe here. Blobs written before
            // 2026.08.19.1 have no createdAt, so the grace window cannot
            // protect them; combined with an active writer, every
            // unreferenced blob looks eligible including one inserted a
            // second ago. The activity probe must not fail open: a thrown
            // query is a skip, not "no recent writer".
            let skipReason: string | null = null;
            if (args.skipBlobs) {
              skipReason = "skipBlobs requested";
            } else {
              let probeError = false;
              let lastUpdatedAt: Date | undefined;
              let probeErrorMessage: string | undefined;
              try {
                const newest = await paths.find({}).sort({ updatedAt: -1 })
                  .limit(1).project({ updatedAt: 1 }).toArray();
                lastUpdatedAt = (newest[0] as { updatedAt?: Date } | undefined)
                  ?.updatedAt;
              } catch (err) {
                probeError = true;
                probeErrorMessage = (err as Error).message;
              }

              const nowMs = Date.now();
              let hasCreatedAtBlobs = true;
              if (!probeError) {
                const idleHours = lastUpdatedAt
                  ? (nowMs - lastUpdatedAt.getTime()) / 3_600_000
                  : Infinity;
                if (idleHours < args.activeIdleHours) {
                  const stamped = await blobs.countDocuments({
                    createdAt: { $exists: true },
                  }, { limit: 1 });
                  hasCreatedAtBlobs = stamped > 0;
                }
              }

              skipReason = blobSweepSkipReason({
                probeError,
                lastUpdatedAt,
                nowMs,
                activeIdleHours: args.activeIdleHours,
                hasCreatedAtBlobs,
              });
              if (skipReason !== null) {
                context.logger.warning(
                  "Skipping blob sweep for {namespace}: {reason}",
                  {
                    namespace: ns,
                    reason: skipReason,
                    ...(probeErrorMessage !== undefined
                      ? { error: probeErrorMessage }
                      : {}),
                  },
                );
              }
            }

            const blobRes = skipReason === null
              ? await sweepOrphanBlobs(paths, blobs, {
                dryRun: args.dryRun,
                graceMs: args.graceMinutes * 60_000,
              })
              : null;

            handles.push(
              await context.writeResource("sweep", ns, {
                namespace: ns,
                dryRun: args.dryRun,
                tombstonesTotal: tomb.tombstonesTotal,
                tombstonesDeleted: tomb.tombstonesDeleted,
                tombstonesKept: tomb.tombstonesKept,
                blobsScanned: blobRes?.blobDocsScanned ?? 0,
                orphanBlobs: blobRes?.orphanBlobs ?? 0,
                orphanChunks: blobRes?.orphanChunks ?? 0,
                bytesReclaimed: blobRes?.bytesReclaimed ?? 0,
                skippedTooYoung: blobRes?.skippedTooYoung ?? 0,
                blobsSkipped: skipReason !== null,
                skipReason,
              }),
            );
          }
          return { dataHandles: handles };
        });
      },
    },

    compact: {
      description:
        "Return freed space to the filesystem. Deleting documents only moves space to WiredTiger's free list, so a swept cluster still reports its old size until this runs. Uses force:true, which is required on a replica-set primary and slows concurrent operations — schedule it.",
      arguments: z.object({
        namespaces: z.array(z.string()).default([]).describe(
          "Namespaces to compact; empty means every namespace found",
        ),
        minReusableMb: z.number().default(1).describe(
          "Skip collections holding less reusable space than this",
        ),
      }),
      execute: async (
        args: { namespaces: string[]; minReusableMb: number },
        context: Ctx,
      ) => {
        const { database, tenantId } = context.globalArgs;
        return await withClient(context, async (client) => {
          const targets = args.namespaces.length > 0
            ? args.namespaces
            : await discoverNamespaces(client, database, tenantId);
          const db = client.db(database);
          const handles = [];

          for (const ns of targets) {
            const p = prefix(tenantId, ns);
            let before = 0;
            let after = 0;
            let compacted = 0;
            for (const suffix of ["paths", "blobs"]) {
              const name = `${p}_${suffix}`;
              const s = await collStats(client, database, name);
              if (s.reusable < args.minReusableMb * 1024 * 1024) continue;
              before += s.storage;
              try {
                await db.command({ compact: name, force: true });
                compacted++;
              } catch (err) {
                context.logger.warning("compact {name} failed: {error}", {
                  name,
                  error: (err as Error).message,
                });
              }
              after += (await collStats(client, database, name)).storage;
            }
            // Nothing held enough reusable space to be worth compacting.
            if (compacted === 0) continue;
            context.logger.info(
              "Compacted {namespace}: {before} -> {after} bytes",
              { namespace: ns, before, after },
            );
            handles.push(
              await context.writeResource("compaction", ns, {
                namespace: ns,
                collectionsCompacted: compacted,
                storageBytesBefore: before,
                storageBytesAfter: after,
                bytesReclaimed: before - after,
                compactedAt: new Date().toISOString(),
              }),
            );
          }
          return { dataHandles: handles };
        });
      },
    },
  },
};
