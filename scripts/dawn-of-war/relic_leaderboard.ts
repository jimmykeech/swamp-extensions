/**
 * Shared Relic community-leaderboard behavior for one Dawn of War title.
 *
 * Each game package calls `defineRelicLeaderboard` with its own type and
 * title. The public API is unauthenticated GET requests on
 * dow-api.reliclink.com. `scripts/dawn-of-war/render.py` inlines this file
 * into each package's `leaderboard.ts` so the registry can read the methods.
 */
import { z } from "npm:zod@4";

const DEFAULT_BASE_URL = "https://dow-api.reliclink.com";
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; swamp-dawn-of-war/1.0; +https://github.com/jimmykeech/swamp-extensions)";

/** Which Dawn of War release this behavior reads. */
export type RelicGame = {
  title: string;
  gameName: string;
};

const GlobalArgsSchema = z.object({
  baseUrl: z.string().min(1).default(DEFAULT_BASE_URL).describe(
    "Relic community API origin, without a trailing slash",
  ),
  userAgent: z.string().min(1).default(DEFAULT_USER_AGENT).describe(
    "User-Agent sent on each leaderboard request",
  ),
  requestSpacingMs: z.number().int().min(0).max(5000).default(200).describe(
    "Milliseconds to wait before each Relic call after the first in a run",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const MemberSchema = z.object({
  profileId: z.number().int(),
  alias: z.string(),
  name: z.string(),
  country: z.string(),
  level: z.number().int().nullable(),
  xp: z.number().int().nullable(),
});

const BoardSchema = z.object({
  title: z.string().describe("Relic title slug, such as dow1 or dow2"),
  id: z.number().int(),
  name: z.string(),
  ranked: z.boolean(),
  fetchedAt: z.iso.datetime(),
});

const LadderSchema = z.object({
  title: z.string(),
  leaderboardId: z.number().int(),
  leaderboardName: z.string(),
  rankTotal: z.number().int(),
  recorded: z.number().int(),
  truncated: z.boolean().describe(
    "True when rankTotal is greater than the number of standings stored",
  ),
  fetchedAt: z.iso.datetime(),
});

const StandingSchema = z.object({
  title: z.string(),
  leaderboardId: z.number().int(),
  leaderboardName: z.string(),
  statGroupId: z.number().int(),
  rank: z.number().int(),
  rating: z.number().nullable(),
  wins: z.number().int().nullable(),
  losses: z.number().int().nullable(),
  streak: z.number().int().nullable(),
  drops: z.number().int().nullable(),
  disputes: z.number().int().nullable(),
  highestRank: z.number().int().nullable(),
  highestRankLevel: z.number().int().nullable(),
  highestRating: z.number().nullable(),
  rankLevel: z.number().int().nullable(),
  lastMatchAt: z.iso.datetime().nullable(),
  rankTotal: z.number().int(),
  truncated: z.boolean(),
  fetchedAt: z.iso.datetime(),
  members: z.array(MemberSchema),
});

type Board = z.infer<typeof BoardSchema>;
type Standing = z.infer<typeof StandingSchema>;
type Ladder = z.infer<typeof LadderSchema>;
type Member = z.infer<typeof MemberSchema>;

/** Minimal logger surface swamp injects into the execute context. */
type Logger = {
  info: (msg: string, props?: Record<string, unknown>) => void;
};

type ExecContext = {
  globalArgs: GlobalArgs;
  logger?: Logger;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};

type DataHandle = { name: string };

type CatalogBoard = { id: number; name: string; ranked: boolean };

type ParsedPage = { rankTotal: number; rows: StandingDraft[] };

type StandingDraft = Omit<
  Standing,
  | "title"
  | "leaderboardId"
  | "leaderboardName"
  | "rankTotal"
  | "truncated"
  | "fetchedAt"
>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function int(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : Math.trunc(n);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function summarize(body: string): string {
  const trimmed = body.trim();
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}

function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Relic's lastmatchdate is unix seconds. Zero means no match yet. */
function lastMatchAt(value: unknown): string | null {
  const n = num(value);
  if (n === null || n <= 0) return null;
  const ms = n > 10_000_000_000 ? n : n * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function relicUrl(
  baseUrl: string,
  endpoint: string,
  query: Record<string, string | number>,
): string {
  const root = baseUrl.replace(/\/+$/, "");
  const url = new URL(`${root}/community/leaderboard/${endpoint}`);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function clampInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = typeof value === "number" && Number.isFinite(value)
    ? Math.trunc(value)
    : fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Build a read-only leaderboard behavior for a single Relic title.
 * `boards` lists the ladders. `sync` stores one ladder and its standings.
 */
type Pace = { calls: number };

export function defineRelicLeaderboard(game: RelicGame) {
  async function getJson(
    ctx: ExecContext,
    what: string,
    url: string,
    pace: Pace,
  ): Promise<Record<string, unknown>> {
    const spacing = clampInt(ctx.globalArgs.requestSpacingMs, 200, 0, 5000);
    if (pace.calls > 0 && spacing > 0) {
      await new Promise((resolve) => setTimeout(resolve, spacing));
    }
    pace.calls += 1;

    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          "Accept": "application/json",
          "User-Agent": ctx.globalArgs.userAgent || DEFAULT_USER_AGENT,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Relic ${what} request failed (transient): ${message}`,
      );
    }

    const body = await response.text();
    if (!response.ok) {
      const kind = isTransient(response.status) ? "transient" : "permanent";
      const hint = response.status === 404
        ? ` (title ${game.title} is not on this host)`
        : "";
      throw new Error(
        `Relic ${what} failed (${kind}): HTTP ${response.status}${hint} — ${
          summarize(body)
        }`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(
        `Relic ${what} returned non-JSON (permanent): HTTP ${response.status} — ${
          summarize(body)
        }`,
      );
    }

    const obj = asRecord(parsed);
    const result = obj ? asRecord(obj.result) : null;
    const code = result ? num(result.code) : null;
    if (!obj || !result || code !== 0) {
      const message = result ? text(result.message) : "no result";
      throw new Error(
        `Relic ${what} failed (permanent): code ${
          code ?? "missing"
        } ${message}`,
      );
    }
    return obj;
  }

  function parseMembers(value: unknown): Member[] {
    if (!Array.isArray(value)) return [];
    const members: Member[] = [];
    for (const item of value) {
      const member = asRecord(item);
      const profileId = member ? int(member.profile_id) : null;
      if (!member || profileId === null) continue;
      members.push({
        profileId,
        alias: text(member.alias),
        name: text(member.name),
        country: text(member.country),
        level: int(member.level),
        xp: int(member.xp),
      });
    }
    return members;
  }

  function parseCatalog(payload: Record<string, unknown>): CatalogBoard[] {
    const raw = payload.leaderboards;
    if (!Array.isArray(raw)) {
      throw new Error(
        `Relic ${game.title} catalog did not include a leaderboards array`,
      );
    }
    const boards: CatalogBoard[] = [];
    for (const item of raw) {
      const board = asRecord(item);
      const id = board ? int(board.id) : null;
      if (!board || id === null) {
        throw new Error(
          `Relic ${game.title} catalog returned a board without an id`,
        );
      }
      boards.push({
        id,
        name: text(board.name),
        ranked: board.isranked === 1 || board.isranked === true,
      });
    }
    boards.sort((a, b) => a.id - b.id);
    return boards;
  }

  function parsePage(payload: Record<string, unknown>): ParsedPage {
    const rankTotal = int(payload.rankTotal);
    if (rankTotal === null) {
      throw new Error(
        `Relic ${game.title} ladder response did not include rankTotal`,
      );
    }
    const groups = new Map<number, Member[]>();
    if (Array.isArray(payload.statGroups)) {
      for (const item of payload.statGroups) {
        const group = asRecord(item);
        const id = group ? int(group.id) : null;
        if (!group || id === null) continue;
        groups.set(id, parseMembers(group.members));
      }
    }
    if (!Array.isArray(payload.leaderboardStats)) {
      throw new Error(
        `Relic ${game.title} ladder response did not include leaderboardStats`,
      );
    }
    const rows: StandingDraft[] = [];
    for (const item of payload.leaderboardStats) {
      const stat = asRecord(item);
      const statGroupId = stat ? int(stat.statgroup_id) : null;
      const rank = stat ? int(stat.rank) : null;
      if (!stat || statGroupId === null || rank === null) {
        throw new Error(
          `Relic ${game.title} ladder returned a row without statgroup_id or rank`,
        );
      }
      rows.push({
        statGroupId,
        rank,
        rating: num(stat.rating),
        wins: int(stat.wins),
        losses: int(stat.losses),
        streak: int(stat.streak),
        drops: int(stat.drops),
        disputes: int(stat.disputes),
        highestRank: int(stat.highestrank),
        highestRankLevel: int(stat.highestranklevel),
        highestRating: num(stat.highestrating),
        rankLevel: int(stat.ranklevel),
        lastMatchAt: lastMatchAt(stat.lastmatchdate),
        members: groups.get(statGroupId) ?? [],
      });
    }
    return { rankTotal, rows };
  }

  async function loadCatalog(
    ctx: ExecContext,
    pace: Pace,
  ): Promise<CatalogBoard[]> {
    const baseUrl = (ctx.globalArgs.baseUrl || DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    );
    const url = relicUrl(baseUrl, "getAvailableLeaderboards", {
      title: game.title,
    });
    const payload = await getJson(ctx, `${game.title} catalog`, url, pace);
    return parseCatalog(payload);
  }

  return {
    globalArguments: GlobalArgsSchema,
    resources: {
      board: {
        description: `One ${game.gameName} leaderboard definition`,
        schema: BoardSchema,
        lifetime: "infinite",
        garbageCollection: 10,
      },
      ladder: {
        description:
          `Summary of one ${game.gameName} ladder pull, including whether the stored standings are a partial page`,
        schema: LadderSchema,
        lifetime: "infinite",
        garbageCollection: 10,
      },
      standing: {
        description:
          `One ranked group on a ${game.gameName} ladder, joined to its players by statgroup id`,
        schema: StandingSchema,
        lifetime: "infinite",
        garbageCollection: 10,
      },
    },
    boards: {
      description:
        `List ${game.gameName} leaderboards from Relic (title ${game.title}). ` +
        "Writes one board per ladder. Read-only.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: ExecContext,
      ): Promise<{ dataHandles: DataHandle[] }> => {
        const pace: Pace = { calls: 0 };
        ctx.logger?.info("Fetching {game} leaderboard catalog", {
          game: game.gameName,
        });
        const fetchedAt = new Date().toISOString();
        const boards = await loadCatalog(ctx, pace);
        const handles: DataHandle[] = [];
        for (const board of boards) {
          const record: Board = {
            title: game.title,
            id: board.id,
            name: board.name,
            ranked: board.ranked,
            fetchedAt,
          };
          handles.push(
            await ctx.writeResource(
              "board",
              `board-${board.id}`,
              record,
            ),
          );
        }
        ctx.logger?.info("Recorded {count} {game} boards", {
          count: handles.length,
          game: game.gameName,
        });
        return { dataHandles: handles };
      },
    },
    sync: {
      description:
        `Record one ${game.gameName} ladder (title ${game.title}). ` +
        "Best rank first. Writes a ladder summary and one standing per " +
        "ranked group. Set limit to store fewer than the full ladder; " +
        "truncated is true when players remain. Read-only.",
      arguments: z.object({
        leaderboardId: z.number().int().nonnegative().describe(
          "Leaderboard id from boards",
        ),
        limit: z.number().int().min(1).max(1000).default(100).describe(
          "Maximum standings to store",
        ),
        pageSize: z.number().int().min(1).max(200).default(100).describe(
          "Players requested per Relic page",
        ),
      }),
      execute: async (
        args: { leaderboardId: number; limit?: number; pageSize?: number },
        ctx: ExecContext,
      ): Promise<{ dataHandles: DataHandle[] }> => {
        const pace: Pace = { calls: 0 };
        const leaderboardId = args.leaderboardId;
        const limit = clampInt(args.limit, 100, 1, 1000);
        const pageSize = clampInt(args.pageSize, 100, 1, 200);
        ctx.logger?.info("Fetching {game} ladder {id}", {
          game: game.gameName,
          id: leaderboardId,
        });

        const boards = await loadCatalog(ctx, pace);
        const board = boards.find((item) => item.id === leaderboardId);
        if (!board) {
          throw new Error(
            `Leaderboard ${leaderboardId} is not a ${game.title} board. Run boards to list ids.`,
          );
        }

        const baseUrl = (ctx.globalArgs.baseUrl || DEFAULT_BASE_URL).replace(
          /\/+$/,
          "",
        );
        const rows: StandingDraft[] = [];
        const seen = new Set<number>();
        let rankTotal = 0;
        let pages = 0;
        let stalled = false;
        while (rows.length < limit && pages < 25) {
          const count = Math.min(pageSize, limit - rows.length);
          const start = rows.length + 1;
          const url = relicUrl(baseUrl, "getleaderboard2", {
            title: game.title,
            leaderboard_id: leaderboardId,
            start,
            count,
            sortBy: 1,
          });
          const payload = await getJson(
            ctx,
            `${game.title} ladder ${leaderboardId}`,
            url,
            pace,
          );
          const page = parsePage(payload);
          pages += 1;
          rankTotal = Math.max(rankTotal, page.rankTotal);
          if (page.rows.length === 0) break;
          let added = 0;
          for (const row of page.rows) {
            if (seen.has(row.statGroupId)) {
              stalled = true;
              break;
            }
            seen.add(row.statGroupId);
            rows.push(row);
            added += 1;
            if (rows.length >= limit) break;
          }
          if (stalled || added === 0 || rows.length >= rankTotal) break;
        }

        const truncated = rankTotal > rows.length;
        const fetchedAt = new Date().toISOString();
        const ladder: Ladder = {
          title: game.title,
          leaderboardId,
          leaderboardName: board.name,
          rankTotal,
          recorded: rows.length,
          truncated,
          fetchedAt,
        };
        const handles: DataHandle[] = [
          await ctx.writeResource(
            "ladder",
            `ladder-${leaderboardId}`,
            ladder,
          ),
        ];
        for (const row of rows) {
          const standing: Standing = {
            title: game.title,
            leaderboardId,
            leaderboardName: board.name,
            statGroupId: row.statGroupId,
            rank: row.rank,
            rating: row.rating,
            wins: row.wins,
            losses: row.losses,
            streak: row.streak,
            drops: row.drops,
            disputes: row.disputes,
            highestRank: row.highestRank,
            highestRankLevel: row.highestRankLevel,
            highestRating: row.highestRating,
            rankLevel: row.rankLevel,
            lastMatchAt: row.lastMatchAt,
            rankTotal,
            truncated,
            fetchedAt,
            members: row.members,
          };
          handles.push(
            await ctx.writeResource(
              "standing",
              `s-${leaderboardId}-${row.statGroupId}`,
              standing,
            ),
          );
        }
        ctx.logger?.info("Recorded {count} standings on {game} ladder {id}", {
          count: rows.length,
          game: game.gameName,
          id: leaderboardId,
        });
        return { dataHandles: handles };
      },
    },
  };
}
