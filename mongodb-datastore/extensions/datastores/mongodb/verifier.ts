import type { ClientHandle } from "./client.ts";
import type { MongoDatastoreConfig } from "./config.ts";

export interface DatastoreHealthResult {
  readonly healthy: boolean;
  readonly message: string;
  readonly latencyMs: number;
  readonly datastoreType: string;
  readonly details?: Record<string, string>;
}

export interface DatastoreVerifier {
  verify(): Promise<DatastoreHealthResult>;
}

const TYPE = "@jamesakeech/mongodb-datastore";

/** Fields shared by MongoDB `hello` (5.0+) and `isMaster` (4.x) replies. */
export interface HelloCommandDocument {
  readonly setName?: string;
  readonly isWritablePrimary?: boolean;
  readonly ismaster?: boolean;
  readonly primary?: string;
}

/** Topology view used by replica-set and primary health checks. */
export interface NormalizedHello {
  readonly setName: string | undefined;
  readonly isWritablePrimary: boolean;
  readonly primary: string | undefined;
}

/**
 * Maps a hello or isMaster command document onto one topology view.
 *
 * `setName` and `primary` come from the same fields on both replies. A writable
 * primary is `isWritablePrimary === true` (hello) or `ismaster === true`
 * (isMaster).
 */
export function normalizeHelloReply(
  reply: HelloCommandDocument,
): NormalizedHello {
  return {
    setName: reply.setName,
    isWritablePrimary: reply.isWritablePrimary === true ||
      reply.ismaster === true,
    primary: reply.primary,
  };
}

/**
 * True when a failed `hello` is CommandNotFound (MongoDB 4.x), not a
 * connectivity failure. Code 59, or a message containing both
 * "no such command" and "hello".
 */
export function isUnknownHelloCommand(error: unknown): boolean {
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code: unknown }).code === 59
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("no such command") && message.includes("hello");
}

export function createVerifier(
  cfg: MongoDatastoreConfig,
  getClient: (repoDir: string) => Promise<ClientHandle>,
  repoDir: string,
): DatastoreVerifier {
  return {
    async verify(): Promise<DatastoreHealthResult> {
      const start = performance.now();
      try {
        const { client } = await getClient(repoDir);
        const admin = client.db("admin");
        let reply: HelloCommandDocument;
        try {
          reply = await admin.command({ hello: 1 }) as HelloCommandDocument;
        } catch (error) {
          if (!isUnknownHelloCommand(error)) throw error;
          reply = await admin.command({ isMaster: 1 }) as HelloCommandDocument;
        }
        const hello = normalizeHelloReply(reply);
        const latencyMs = Math.round(performance.now() - start);

        if (!hello.setName) {
          return {
            healthy: false,
            message:
              "MongoDB is reachable but not running as a replica set — change streams require a replica set or sharded cluster",
            latencyMs,
            datastoreType: TYPE,
            details: { database: cfg.database },
          };
        }

        if (!hello.isWritablePrimary) {
          return {
            healthy: false,
            message:
              `Connected to replica set ${hello.setName} but this member is not the primary (primary: ${
                hello.primary ?? "unknown"
              })`,
            latencyMs,
            datastoreType: TYPE,
            details: {
              database: cfg.database,
              replicaSet: hello.setName,
            },
          };
        }

        return {
          healthy: true,
          message:
            `OK — connected to ${hello.setName} as primary, database '${cfg.database}', namespace '${collectionPrefix()}'`,
          latencyMs,
          datastoreType: TYPE,
          details: {
            database: cfg.database,
            replicaSet: hello.setName,
            tenantId: cfg.tenantId,
            namespace: cfg.namespace,
          },
        };
      } catch (error) {
        return {
          healthy: false,
          message: `Cannot reach MongoDB: ${
            error instanceof Error ? error.message : String(error)
          }`,
          latencyMs: Math.round(performance.now() - start),
          datastoreType: TYPE,
          details: { uri: sanitizeUri(cfg.uri) },
        };
      }

      function collectionPrefix(): string {
        return `t_${cfg.tenantId}_r_${cfg.namespace}`;
      }
    },
  };
}

/**
 * Redacts userinfo from a MongoDB URI for health-check details.
 *
 * Userinfo is the part before the last `@` in the authority (before the first
 * `/` or `?`). Matching the first `@` would leak a password that contains `@`.
 */
export function sanitizeUri(uri: string): string {
  const schemeEnd = uri.indexOf("://");
  if (schemeEnd === -1) return uri;
  const prefix = uri.slice(0, schemeEnd + 3);
  const rest = uri.slice(schemeEnd + 3);
  const authorityEnd = rest.search(/[/?]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const suffix = authorityEnd === -1 ? "" : rest.slice(authorityEnd);
  const lastAt = authority.lastIndexOf("@");
  if (lastAt === -1) return uri;
  return `${prefix}***@${authority.slice(lastAt + 1)}${suffix}`;
}
