/**
 * `@jamesakeech/deadlock` — read Deadlock stats from the community Deadlock API.
 *
 * One behavior instance talks to `https://api.deadlock-api.com`. That API is
 * run by the community, not by Valve, and the public read endpoints used here
 * need no key. An optional `X-API-KEY` only raises the shared analytics queue
 * limit.
 *
 * `sync` is the player pull: Steam profile, rank, per-hero stats, and a capped
 * recent match list, for up to eight account ids in one call. `gameStats`
 * records population averages and one row per hero. `leaderboard`, `heroes`,
 * `ranks`, and `lookup` cover the rest of the read surface. Nothing here
 * creates a match or writes back to the API.
 *
 * Game-mode integers are `ECitadelGameMode` and match-mode integers are
 * `ECitadelMatchMode` from the Deadlock protobufs. The query strings are the
 * API's names: Street Brawl is game mode 4, not 2.
 *
 * @module
 */
import { z } from "npm:zod@4";

const DEFAULT_BASE_URL = "https://api.deadlock-api.com";
const DEFAULT_USER_AGENT =
  "swamp-jamesakeech-deadlock/1.0 (+https://github.com/jimmykeech/swamp-extensions)";

const REGIONS = ["Europe", "Asia", "NAmerica", "SAmerica", "Oceania"] as const;

/** Query values the analytics and player-stats endpoints document. */
const GAME_MODE_ARGS = ["normal", "street_brawl", "both"] as const;
const MATCH_MODE_ARGS = [
  "ranked,unranked",
  "ranked",
  "unranked",
  "private_lobby",
  "coop_bot",
  "server_test",
  "tutorial",
  "hero_labs",
] as const;

const GAME_MODE_IDS: Record<string, number> = {
  normal: 1,
  street_brawl: 4,
};

const MATCH_MODE_IDS: Record<string, number> = {
  unranked: 1,
  private_lobby: 2,
  coop_bot: 3,
  ranked: 4,
  server_test: 5,
  tutorial: 6,
  hero_labs: 7,
};

const GAME_MODE_LABELS: Record<number, string> = {
  0: "Invalid",
  1: "Normal",
  2: "1v1 Test",
  3: "Sandbox",
  4: "Street Brawl",
  5: "Explore NYC",
  6: "Internal",
  7: "Internal 02",
};

const MATCH_MODE_LABELS: Record<number, string> = {
  0: "Invalid",
  1: "Unranked",
  2: "Private lobby",
  3: "Co-op bot",
  4: "Ranked",
  5: "Server test",
  6: "Tutorial",
  7: "Hero labs",
  8: "New player placement",
  9: "Dev matchmaking",
};

const OUTCOME_LABELS: Record<number, string> = {
  0: "Invalid",
  1: "Win",
  2: "Loss",
  3: "Penalized",
  4: "Penalized party",
  5: "Not scored",
};

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];

const AccountIdSchema = z.number().int().positive().max(4294967295);

const GlobalArgsSchema = z.object({
  baseUrl: z.string().min(1).default(DEFAULT_BASE_URL).describe(
    "Deadlock API origin, without a trailing slash",
  ),
  userAgent: z.string().min(1).default(DEFAULT_USER_AGENT).describe(
    "User-Agent sent on each request",
  ),
  requestSpacingMs: z.number().int().min(0).max(5000).default(150).describe(
    "Milliseconds to wait before each API call after the first in a run",
  ),
  apiKey: z.string().default("").meta({ sensitive: true }).describe(
    "Optional Deadlock API key sent as X-API-KEY. Public reads work without one. Source from a vault when set.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const GameModeArgSchema = z.enum(GAME_MODE_ARGS).default("normal").describe(
  "normal, street_brawl, or both. both sends normal,street_brawl",
);
const MatchModeArgSchema = z.enum(MATCH_MODE_ARGS).default("ranked,unranked")
  .describe(
    "Match modes to include. The API's own default is ranked,unranked",
  );

const UnixSchema = z.number().int().nonnegative().optional().describe(
  "Unix timestamp filter. Omit it and player stats stay unscoped; population stats then use the API's trailing 30 days",
);

const HeroesArgsSchema = z.object({
  onlyActive: z.boolean().default(true).describe(
    "When true, ask the API for only_active heroes",
  ),
});

const LookupArgsSchema = z.object({
  query: z.string().min(1).max(64).optional().describe(
    "Steam persona name or account id text for /v1/players/steam-search",
  ),
  accountId: AccountIdSchema.optional().describe(
    "One 32-bit Steam account id. Not a SteamID64",
  ),
  accountIds: z.array(AccountIdSchema).max(8).optional().describe(
    "Several 32-bit Steam account ids. Pass as accountIds:json=[1,2]",
  ),
  limit: z.number().int().min(1).max(20).default(5).describe(
    "Maximum search hits to store. Ignored for an explicit account id list",
  ),
});

const SyncArgsSchema = z.object({
  accountId: AccountIdSchema.optional().describe(
    "One 32-bit Steam account id",
  ),
  accountIds: z.array(AccountIdSchema).max(8).optional().describe(
    "Several 32-bit Steam account ids, at most eight including accountId",
  ),
  gameMode: GameModeArgSchema,
  matchMode: MatchModeArgSchema,
  matchLimit: z.number().int().min(1).max(100).default(20).describe(
    "Recent matching matches to store per account, newest first",
  ),
  minUnixTimestamp: UnixSchema,
  maxUnixTimestamp: UnixSchema,
});

const LeaderboardArgsSchema = z.object({
  region: z.enum(REGIONS).describe(
    "Europe, Asia, NAmerica, SAmerica, or Oceania",
  ),
  heroId: z.number().int().nonnegative().max(255).optional().describe(
    "Hero id for that hero's board. Omit for the regional board",
  ),
  limit: z.number().int().min(1).max(200).default(25).describe(
    "Entries to store. The API returns at most 1000",
  ),
});

const GameStatsArgsSchema = z.object({
  gameMode: GameModeArgSchema,
  matchMode: MatchModeArgSchema,
  minUnixTimestamp: UnixSchema,
  maxUnixTimestamp: UnixSchema,
});

const Iso = z.iso.datetime();

const HeroSchema = z.object({
  id: z.number().int(),
  className: z.string(),
  name: z.string(),
  heroType: z.string().nullable(),
  role: z.string().nullable(),
  playerSelectable: z.boolean(),
  disabled: z.boolean(),
  inDevelopment: z.boolean(),
  tags: z.array(z.string()),
  fetchedAt: Iso,
});

const RankTierSchema = z.object({
  tier: z.number().int(),
  name: z.string(),
  color: z.string(),
  imageUrl: z.string(),
  fetchedAt: Iso,
});

const PlayerSchema = z.object({
  accountId: AccountIdSchema,
  personaName: z.string(),
  profileUrl: z.string(),
  avatarUrl: z.string(),
  countryCode: z.string().nullable(),
  realName: z.string().nullable(),
  matchesPlayedLast30d: z.number().int().nonnegative(),
  lastTeamAvgBadge: z.number().int().nonnegative().nullable(),
  profileUpdatedAt: Iso,
  fetchedAt: Iso,
});

const SearchSchema = z.object({
  kind: z.enum(["query", "accounts"]),
  query: z.string().nullable(),
  requestedAccountIds: z.array(AccountIdSchema),
  recorded: z.number().int().nonnegative(),
  truncated: z.boolean(),
  fetchedAt: Iso,
});

const PlayerStatsSchema = z.object({
  accountId: AccountIdSchema,
  personaName: z.string().nullable(),
  badge: z.number().int().nonnegative(),
  rankTier: z.number().int().nonnegative(),
  subrank: z.number().int().nonnegative(),
  rankName: z.string(),
  rankLabel: z.string(),
  lastRankedMatchId: z.number().int().nonnegative().nullable(),
  lastRankedMatchAt: Iso.nullable(),
  matchesPlayed: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  winRate: z.number().nullable(),
  kills: z.number().int().nonnegative(),
  deaths: z.number().int().nonnegative(),
  assists: z.number().int().nonnegative(),
  kda: z.number().nullable(),
  timePlayedS: z.number().int().nonnegative(),
  matchesAvailable: z.number().int().nonnegative(),
  matchesRecorded: z.number().int().nonnegative(),
  matchesTruncated: z.boolean(),
  gameMode: z.string(),
  matchMode: z.string(),
  fetchedAt: Iso,
});

const HeroStatSchema = z.object({
  accountId: AccountIdSchema,
  heroId: z.number().int().nonnegative(),
  heroName: z.string().nullable(),
  gameMode: z.string(),
  matchMode: z.string(),
  matchesPlayed: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  winRate: z.number().nullable(),
  timePlayedS: z.number().int().nonnegative(),
  lastPlayedAt: Iso.nullable(),
  kills: z.number().int().nonnegative(),
  deaths: z.number().int().nonnegative(),
  assists: z.number().int().nonnegative(),
  kda: z.number().nullable(),
  endingLevel: z.number(),
  totalPlayerDamage: z.number().int().nonnegative(),
  totalPlayerDamageTaken: z.number().int().nonnegative(),
  totalBossDamage: z.number().int().nonnegative(),
  totalCreepDamage: z.number().int().nonnegative(),
  totalNeutralDamage: z.number().int().nonnegative(),
  deniesPerMatch: z.number(),
  killsPerMin: z.number(),
  deathsPerMin: z.number(),
  assistsPerMin: z.number(),
  deniesPerMin: z.number(),
  networthPerMin: z.number(),
  lastHitsPerMin: z.number(),
  damagePerMin: z.number(),
  damagePerSoul: z.number(),
  damageMitigatedPerMin: z.number(),
  damageTakenPerMin: z.number(),
  damageTakenPerSoul: z.number(),
  creepsPerMin: z.number(),
  objDamagePerMin: z.number(),
  objDamagePerSoul: z.number(),
  accuracy: z.number(),
  critShotRate: z.number(),
  mvpFirst: z.number().int().nonnegative(),
  mvpSecond: z.number().int().nonnegative(),
  mvpThird: z.number().int().nonnegative(),
  mvpRatedMatches: z.number().int().nonnegative(),
  fetchedAt: Iso,
});

const MatchSchema = z.object({
  accountId: AccountIdSchema,
  matchId: z.number().int().nonnegative(),
  heroId: z.number().int().nonnegative(),
  heroName: z.string().nullable(),
  startedAt: Iso,
  durationS: z.number().int().nonnegative(),
  heroLevel: z.number().int().nonnegative(),
  gameMode: z.number().int().nonnegative(),
  gameModeLabel: z.string(),
  matchMode: z.number().int().nonnegative(),
  matchModeLabel: z.string(),
  team: z.number().int().nonnegative(),
  matchResult: z.number().int().nonnegative().describe(
    "API match_result. For a finished match this is the winning team, 0 or 1",
  ),
  outcome: z.number().int().nonnegative(),
  outcomeLabel: z.string(),
  kills: z.number().int().nonnegative(),
  deaths: z.number().int().nonnegative(),
  assists: z.number().int().nonnegative(),
  denies: z.number().int().nonnegative(),
  lastHits: z.number().int().nonnegative(),
  netWorth: z.number().int().nonnegative(),
  rankedBadge: z.number().int().nonnegative().nullable(),
  rankedDelta: z.number().int().nullable(),
  calibration: z.boolean().nullable(),
  usedDemotionProtection: z.boolean().nullable(),
  lowPriPool: z.boolean().nullable(),
  brawlScoreTeam0: z.number().int().nullable(),
  brawlScoreTeam1: z.number().int().nullable(),
  fetchedAt: Iso,
});

const LeaderboardSchema = z.object({
  region: z.enum(REGIONS),
  heroId: z.number().int().nonnegative().nullable(),
  recorded: z.number().int().nonnegative(),
  truncated: z.boolean(),
  fetchedAt: Iso,
});

const StandingSchema = z.object({
  region: z.enum(REGIONS),
  heroId: z.number().int().nonnegative().nullable(),
  place: z.number().int().positive().nullable().describe(
    "Leaderboard place from the API. Ties share a place and skip the next",
  ),
  index: z.number().int().nonnegative(),
  accountName: z.string().nullable(),
  possibleAccountIds: z.array(z.number().int().nonnegative()).describe(
    "Steam ids the API guessed from the persona name. Names are not unique, so this list can be wrong",
  ),
  topHeroIds: z.array(z.number().int().nonnegative()),
  topHeroNames: z.array(z.string().nullable()),
  truncated: z.boolean(),
  fetchedAt: Iso,
});

const GameStatsSchema = z.object({
  gameMode: z.string(),
  matchMode: z.string(),
  bucket: z.number().int().nonnegative(),
  minUnixTimestamp: z.number().int().nonnegative().nullable(),
  maxUnixTimestamp: z.number().int().nonnegative().nullable(),
  totalMatches: z.number().int().nonnegative(),
  totalPlayers: z.number().int().nonnegative(),
  avgDurationS: z.number(),
  avgKills: z.number(),
  avgDeaths: z.number(),
  avgAssists: z.number(),
  avgKdRatio: z.number(),
  avgNetWorth: z.number(),
  avgLastHits: z.number(),
  avgDenies: z.number(),
  avgPlayerDamage: z.number(),
  avgPlayerDamageTaken: z.number(),
  avgBossDamage: z.number(),
  avgAccuracy: z.number(),
  avgEndingLevel: z.number(),
  avgCreepKills: z.number(),
  avgNeutralKills: z.number(),
  abandonRate: z.number(),
  midBossKillRate: z.number(),
  team0Wins: z.number().int().nonnegative(),
  team1Wins: z.number().int().nonnegative(),
  fetchedAt: Iso,
});

const HeroMetaSchema = z.object({
  heroId: z.number().int().nonnegative(),
  heroName: z.string().nullable(),
  bucket: z.number().int().nonnegative(),
  gameMode: z.string(),
  matchMode: z.string(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  matches: z.number().int().nonnegative(),
  winRate: z.number().nullable(),
  totalKills: z.number().int().nonnegative(),
  totalDeaths: z.number().int().nonnegative(),
  totalAssists: z.number().int().nonnegative(),
  totalNetWorth: z.number().int().nonnegative(),
  totalLastHits: z.number().int().nonnegative(),
  totalDenies: z.number().int().nonnegative(),
  totalPlayerDamage: z.number().int().nonnegative(),
  totalPlayerDamageTaken: z.number().int().nonnegative(),
  fetchedAt: Iso,
});

type Hero = z.infer<typeof HeroSchema>;
type Player = z.infer<typeof PlayerSchema>;
type HeroStat = z.infer<typeof HeroStatSchema>;
type MatchRow = z.infer<typeof MatchSchema>;

/** Schemas keyed by resource spec, so tests can re-check every write. */
export const resourceSchemas = {
  hero: HeroSchema,
  rankTier: RankTierSchema,
  player: PlayerSchema,
  search: SearchSchema,
  playerStats: PlayerStatsSchema,
  heroStat: HeroStatSchema,
  match: MatchSchema,
  leaderboard: LeaderboardSchema,
  standing: StandingSchema,
  gameStats: GameStatsSchema,
  heroMeta: HeroMetaSchema,
} as const;

type SpecName = keyof typeof resourceSchemas;

/** Failure talking to the Deadlock API, or a payload that does not match it. */
export class DeadlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeadlockError";
  }
}

type DataHandle = { name: string };

type StoredRow = { name?: string; specName?: string };

interface MethodContext {
  globalArgs: Partial<GlobalArgs>;
  signal?: AbortSignal;
  definition?: { name: string };
  logger?: {
    info: (msg: string, props?: Record<string, unknown>) => void;
    warning: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    instanceName: string,
    data: Record<string, unknown>,
  ) => Promise<DataHandle>;
  deleteResource?: (instanceName: string) => Promise<void>;
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<StoredRow[]>;
}

type Settings = {
  baseUrl: string;
  userAgent: string;
  requestSpacingMs: number;
  apiKey: string;
};

type Pace = { calls: number };

/** Wire value sent as the game_mode query parameter. */
export function gameModeWire(arg: (typeof GAME_MODE_ARGS)[number]): string {
  return arg === "both" ? "normal,street_brawl" : arg;
}

/** Game-mode ids a stored match must have to match the filter. */
export function acceptedGameModeIds(wire: string): Set<number> {
  const ids = new Set<number>();
  for (const part of wire.split(",")) {
    const id = GAME_MODE_IDS[part];
    if (id === undefined) {
      throw new DeadlockError(`Unsupported game mode ${part}`);
    }
    ids.add(id);
  }
  return ids;
}

/** Match-mode ids a stored match must have to match the filter. */
export function acceptedMatchModeIds(wire: string): Set<number> {
  const ids = new Set<number>();
  for (const part of wire.split(",")) {
    const id = MATCH_MODE_IDS[part];
    if (id === undefined) {
      throw new DeadlockError(`Unsupported match mode ${part}`);
    }
    ids.add(id);
  }
  return ids;
}

/** Label for an `ECitadelGameMode` integer. Unknown ids stay readable. */
export function gameModeLabel(id: number): string {
  return GAME_MODE_LABELS[id] ?? `Game mode ${id}`;
}

/** Label for an `ECitadelMatchMode` integer. Unknown ids stay readable. */
export function matchModeLabel(id: number): string {
  return MATCH_MODE_LABELS[id] ?? `Match mode ${id}`;
}

/** Label for `player_match_outcome`. */
export function outcomeLabel(id: number): string {
  return OUTCOME_LABELS[id] ?? `Outcome ${id}`;
}

/**
 * Badge text such as `Ritualist VI`. Tier 0 and an unknown subrank stay as
 * the tier name. `name` comes from `/v1/assets/ranks`.
 */
export function rankLabel(tier: number, subrank: number, name: string): string {
  const base = name || (tier === 0 ? "Obscurus" : `Tier ${tier}`);
  if (tier === 0 || subrank <= 0) return base;
  return `${base} ${ROMAN[subrank] ?? String(subrank)}`;
}

/** Wins divided by matches, or null when the player has no matches. */
export function winRate(wins: number, matches: number): number | null {
  if (matches <= 0) return null;
  return wins / matches;
}

/** (kills + assists) / deaths, treating zero deaths as one. Null with no matches. */
export function kda(
  kills: number,
  deaths: number,
  assists: number,
  matches: number,
): number | null {
  if (matches <= 0) return null;
  return (kills + assists) / Math.max(deaths, 1);
}

function settingsFrom(globalArgs: Partial<GlobalArgs>): Settings {
  const parsed = GlobalArgsSchema.parse(globalArgs);
  return {
    baseUrl: parsed.baseUrl.replace(/\/+$/, ""),
    userAgent: parsed.userAgent,
    requestSpacingMs: parsed.requestSpacingMs,
    apiKey: parsed.apiKey,
  };
}

function collectAccountIds(
  accountId: number | undefined,
  accountIds: number[] | undefined,
): number[] {
  const unique: number[] = [];
  const seen = new Set<number>();
  for (const id of [accountId, ...(accountIds ?? [])]) {
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

function requireAccounts(ids: number[]): number[] {
  if (ids.length === 0) {
    throw new DeadlockError("Pass accountId or accountIds");
  }
  if (ids.length > 8) {
    throw new DeadlockError("At most 8 account ids per call");
  }
  return ids;
}

function filterKey(gameMode: string, matchMode: string): string {
  return `${gameMode}__${matchMode}`
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason ?? new DeadlockError("Deadlock API request was aborted"),
      );
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (!Number.isInteger(seconds) || seconds < 0) return null;
  return seconds;
}

function clip(text: string, apiKey: string): string {
  const redacted = apiKey ? text.replaceAll(apiKey, "[REDACTED]") : text;
  const flat = redacted.replace(/\s+/g, " ").trim();
  if (flat.length <= 240) return flat;
  return `${flat.slice(0, 240)}…`;
}

function joinUrl(
  base: string,
  path: string,
  query: Record<string, string | number | undefined>,
): string {
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function getJson(
  settings: Settings,
  pace: Pace,
  signal: AbortSignal | undefined,
  path: string,
  query: Record<string, string | number | undefined> = {},
): Promise<unknown> {
  if (pace.calls > 0) await delay(settings.requestSpacingMs, signal);
  pace.calls += 1;
  const url = joinUrl(settings.baseUrl, path, query);
  return await requestJson(url, settings, signal, 0);
}

async function requestJson(
  url: string,
  settings: Settings,
  signal: AbortSignal | undefined,
  attempt: number,
): Promise<unknown> {
  const headers = new Headers({
    accept: "application/json",
    "user-agent": settings.userAgent,
  });
  if (settings.apiKey) headers.set("x-api-key", settings.apiKey);
  const path = new URL(url).pathname;
  let response: Response;
  try {
    response = await fetch(url, { headers, signal });
  } catch (error) {
    if (error instanceof DeadlockError) throw error;
    if (error instanceof Error && error.name === "AbortError") throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new DeadlockError(
      `Deadlock API request failed for ${path}: ${message}`,
    );
  }
  if ((response.status === 429 || response.status === 503) && attempt === 0) {
    const retry = retryAfterSeconds(response.headers.get("retry-after"));
    if (retry !== null && retry <= 2) {
      await response.body?.cancel();
      await delay(retry * 1000, signal);
      return await requestJson(url, settings, signal, 1);
    }
  }
  const text = await response.text();
  if (!response.ok) {
    const detail = clip(text, settings.apiKey);
    const suffix = detail ? `: ${detail}` : "";
    throw new DeadlockError(
      `Deadlock API ${response.status} for ${path}${suffix}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new DeadlockError(`Deadlock API returned non-JSON for ${path}`);
  }
}

function asObject(payload: unknown, where: string): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new DeadlockError(
      `${where} returned ${arrayOrType(payload)}, expected an object`,
    );
  }
  return payload as Record<string, unknown>;
}

function asRows(payload: unknown, where: string): Record<string, unknown>[] {
  if (!Array.isArray(payload)) {
    throw new DeadlockError(
      `${where} returned ${arrayOrType(payload)}, expected a list`,
    );
  }
  return payload.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new DeadlockError(`${where} row ${index} was not an object`);
    }
    return item as Record<string, unknown>;
  });
}

function arrayOrType(payload: unknown): string {
  if (Array.isArray(payload)) return "a list";
  if (payload === null) return "null";
  return typeof payload;
}

function requiredNumber(
  row: Record<string, unknown>,
  key: string,
  where: string,
): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new DeadlockError(`${where} is missing numeric ${key}`);
  }
  return value;
}

function requiredInt(
  row: Record<string, unknown>,
  key: string,
  where: string,
): number {
  const value = requiredNumber(row, key, where);
  if (!Number.isSafeInteger(value)) {
    throw new DeadlockError(`${where} field ${key} is not an integer`);
  }
  return value;
}

function optionalInt(
  row: Record<string, unknown>,
  key: string,
  where: string,
): number | null {
  const value = row[key];
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new DeadlockError(`${where} field ${key} is not an integer`);
  }
  return value;
}

function requiredString(
  row: Record<string, unknown>,
  key: string,
  where: string,
): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new DeadlockError(`${where} is missing ${key}`);
  }
  return value;
}

function optionalString(
  row: Record<string, unknown>,
  key: string,
  where: string,
): string | null {
  const value = row[key];
  if (value == null) return null;
  if (typeof value !== "string") {
    throw new DeadlockError(`${where} field ${key} is not text`);
  }
  return value;
}

function requiredBool(
  row: Record<string, unknown>,
  key: string,
  where: string,
): boolean {
  const value = row[key];
  if (typeof value !== "boolean") {
    throw new DeadlockError(`${where} is missing ${key}`);
  }
  return value;
}

function optionalBool(
  row: Record<string, unknown>,
  key: string,
  where: string,
): boolean | null {
  const value = row[key];
  if (value == null) return null;
  if (typeof value !== "boolean") {
    throw new DeadlockError(`${where} field ${key} is not a boolean`);
  }
  return value;
}

function intList(
  row: Record<string, unknown>,
  key: string,
  where: string,
): number[] {
  const value = row[key];
  if (!Array.isArray(value)) {
    throw new DeadlockError(`${where} field ${key} was not a list`);
  }
  return value.map((item, index) => {
    if (typeof item !== "number" || !Number.isSafeInteger(item)) {
      throw new DeadlockError(
        `${where} field ${key}[${index}] was not an integer`,
      );
    }
    return item;
  });
}

function stringList(
  row: Record<string, unknown>,
  key: string,
  where: string,
): string[] {
  const value = row[key];
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new DeadlockError(`${where} field ${key} was not a list of strings`);
  }
  return value;
}

function isoTimestamp(value: string, where: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new DeadlockError(`${where} returned an unreadable timestamp`);
  }
  return date.toISOString();
}

function isoFromUnix(value: number | null): string | null {
  if (value == null || value <= 0) return null;
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function timeQuery(
  minUnix: number | undefined,
  maxUnix: number | undefined,
): Record<string, number | undefined> {
  return {
    min_unix_timestamp: minUnix,
    max_unix_timestamp: maxUnix,
  };
}

async function write<S extends SpecName>(
  ctx: MethodContext,
  spec: S,
  name: string,
  data: z.infer<(typeof resourceSchemas)[S]>,
): Promise<DataHandle> {
  const parsed = resourceSchemas[spec].parse(data);
  return await ctx.writeResource(spec, name, parsed as Record<string, unknown>);
}

async function dropStale(
  ctx: MethodContext,
  spec: SpecName,
  keep: Set<string>,
  prefix?: string,
): Promise<void> {
  if (!ctx.readModelData || !ctx.deleteResource || !ctx.definition?.name) {
    return;
  }
  let rows: StoredRow[];
  try {
    rows = await ctx.readModelData(ctx.definition.name, spec);
  } catch (error) {
    ctx.logger?.warning(
      "Could not list existing {spec} records to drop stale ones",
      {
        spec,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return;
  }
  for (const row of rows) {
    if (row.specName !== spec) continue;
    const name = row.name;
    if (!name || keep.has(name)) continue;
    if (prefix !== undefined && !name.startsWith(prefix)) continue;
    await ctx.deleteResource(name);
  }
}

function parseHero(row: Record<string, unknown>): Hero {
  const description = row.description;
  let role: string | null = null;
  if (description != null) {
    role = optionalString(
      asObject(description, "hero description"),
      "role",
      "hero description",
    );
  }
  return {
    id: requiredInt(row, "id", "hero"),
    className: requiredString(row, "class_name", "hero"),
    name: requiredString(row, "name", "hero"),
    heroType: optionalString(row, "hero_type", "hero"),
    role,
    playerSelectable: requiredBool(row, "player_selectable", "hero"),
    disabled: requiredBool(row, "disabled", "hero"),
    inDevelopment: requiredBool(row, "in_development", "hero"),
    tags: stringList(row, "tags", "hero"),
    fetchedAt: "",
  };
}

function parsePlayer(row: Record<string, unknown>, fetchedAt: string): Player {
  return {
    accountId: requiredInt(row, "account_id", "steam profile"),
    personaName: requiredString(row, "personaname", "steam profile"),
    profileUrl: requiredString(row, "profileurl", "steam profile"),
    avatarUrl: requiredString(row, "avatarfull", "steam profile"),
    countryCode: optionalString(row, "countrycode", "steam profile"),
    realName: optionalString(row, "realname", "steam profile"),
    matchesPlayedLast30d: requiredInt(
      row,
      "matches_played_last_30d",
      "steam profile",
    ),
    lastTeamAvgBadge: optionalInt(row, "last_team_avg_badge", "steam profile"),
    profileUpdatedAt: isoTimestamp(
      requiredString(row, "last_updated", "steam profile"),
      "steam profile",
    ),
    fetchedAt,
  };
}

function parseHeroStat(
  row: Record<string, unknown>,
  names: Map<number, string>,
  gameMode: string,
  matchMode: string,
  fetchedAt: string,
): HeroStat {
  const where = "hero stats";
  const matchesPlayed = requiredInt(row, "matches_played", where);
  const wins = requiredInt(row, "wins", where);
  const kills = requiredInt(row, "kills", where);
  const deaths = requiredInt(row, "deaths", where);
  const assists = requiredInt(row, "assists", where);
  const mvp = intList(row, "mvp_rank_counts", where);
  const heroId = requiredInt(row, "hero_id", where);
  return {
    accountId: requiredInt(row, "account_id", where),
    heroId,
    heroName: names.get(heroId) ?? null,
    gameMode,
    matchMode,
    matchesPlayed,
    wins,
    losses: Math.max(0, matchesPlayed - wins),
    winRate: winRate(wins, matchesPlayed),
    timePlayedS: requiredInt(row, "time_played", where),
    lastPlayedAt: isoFromUnix(requiredInt(row, "last_played", where)),
    kills,
    deaths,
    assists,
    kda: kda(kills, deaths, assists, matchesPlayed),
    endingLevel: requiredNumber(row, "ending_level", where),
    totalPlayerDamage: requiredInt(row, "total_player_damage", where),
    totalPlayerDamageTaken: requiredInt(
      row,
      "total_player_damage_taken",
      where,
    ),
    totalBossDamage: requiredInt(row, "total_boss_damage", where),
    totalCreepDamage: requiredInt(row, "total_creep_damage", where),
    totalNeutralDamage: requiredInt(row, "total_neutral_damage", where),
    deniesPerMatch: requiredNumber(row, "denies_per_match", where),
    killsPerMin: requiredNumber(row, "kills_per_min", where),
    deathsPerMin: requiredNumber(row, "deaths_per_min", where),
    assistsPerMin: requiredNumber(row, "assists_per_min", where),
    deniesPerMin: requiredNumber(row, "denies_per_min", where),
    networthPerMin: requiredNumber(row, "networth_per_min", where),
    lastHitsPerMin: requiredNumber(row, "last_hits_per_min", where),
    damagePerMin: requiredNumber(row, "damage_per_min", where),
    damagePerSoul: requiredNumber(row, "damage_per_soul", where),
    damageMitigatedPerMin: requiredNumber(
      row,
      "damage_mitigated_per_min",
      where,
    ),
    damageTakenPerMin: requiredNumber(row, "damage_taken_per_min", where),
    damageTakenPerSoul: requiredNumber(row, "damage_taken_per_soul", where),
    creepsPerMin: requiredNumber(row, "creeps_per_min", where),
    objDamagePerMin: requiredNumber(row, "obj_damage_per_min", where),
    objDamagePerSoul: requiredNumber(row, "obj_damage_per_soul", where),
    accuracy: requiredNumber(row, "accuracy", where),
    critShotRate: requiredNumber(row, "crit_shot_rate", where),
    mvpFirst: mvp[0] ?? 0,
    mvpSecond: mvp[1] ?? 0,
    mvpThird: mvp[2] ?? 0,
    mvpRatedMatches: requiredInt(row, "mvp_rated_matches", where),
    fetchedAt,
  };
}

function parseMatch(
  row: Record<string, unknown>,
  names: Map<number, string>,
  fetchedAt: string,
): MatchRow {
  const where = "match history";
  const heroId = requiredInt(row, "hero_id", where);
  const gameMode = requiredInt(row, "game_mode", where);
  const matchMode = requiredInt(row, "match_mode", where);
  const outcome = requiredInt(row, "player_match_outcome", where);
  const startedAt = isoFromUnix(requiredInt(row, "start_time", where));
  if (!startedAt) throw new DeadlockError(`${where} is missing start_time`);
  const calibration = optionalInt(row, "ranked_calibration_match", where);
  return {
    accountId: requiredInt(row, "account_id", where),
    matchId: requiredInt(row, "match_id", where),
    heroId,
    heroName: names.get(heroId) ?? null,
    startedAt,
    durationS: requiredInt(row, "match_duration_s", where),
    heroLevel: requiredInt(row, "hero_level", where),
    gameMode,
    gameModeLabel: gameModeLabel(gameMode),
    matchMode,
    matchModeLabel: matchModeLabel(matchMode),
    team: requiredInt(row, "player_team", where),
    matchResult: requiredInt(row, "match_result", where),
    outcome,
    outcomeLabel: outcomeLabel(outcome),
    kills: requiredInt(row, "player_kills", where),
    deaths: requiredInt(row, "player_deaths", where),
    assists: requiredInt(row, "player_assists", where),
    denies: requiredInt(row, "denies", where),
    lastHits: requiredInt(row, "last_hits", where),
    netWorth: requiredInt(row, "net_worth", where),
    rankedBadge: optionalInt(row, "ranked_display_badge", where),
    rankedDelta: optionalInt(row, "ranked_delta", where),
    calibration: calibration === null ? null : calibration !== 0,
    usedDemotionProtection: optionalBool(
      row,
      "ranked_used_demotion_protection",
      where,
    ),
    lowPriPool: optionalBool(row, "low_pri_pool", where),
    brawlScoreTeam0: optionalInt(row, "brawl_score_team0", where),
    brawlScoreTeam1: optionalInt(row, "brawl_score_team1", where),
    fetchedAt,
  };
}

async function loadHeroes(
  settings: Settings,
  pace: Pace,
  signal: AbortSignal | undefined,
  onlyActive: boolean,
): Promise<Hero[]> {
  const payload = await getJson(settings, pace, signal, "/v1/assets/heroes", {
    only_active: onlyActive ? "true" : undefined,
  });
  return asRows(payload, "heroes").map(parseHero);
}

async function loadRankNames(
  settings: Settings,
  pace: Pace,
  signal: AbortSignal | undefined,
): Promise<Map<number, string>> {
  const payload = await getJson(settings, pace, signal, "/v1/assets/ranks");
  const names = new Map<number, string>();
  for (const row of asRows(payload, "ranks")) {
    names.set(
      requiredInt(row, "tier", "rank tier"),
      requiredString(row, "name", "rank tier"),
    );
  }
  return names;
}

function heroNameMap(heroes: Hero[]): Map<number, string> {
  return new Map(heroes.map((hero) => [hero.id, hero.name]));
}

function statFilters(
  gameModeArg: (typeof GAME_MODE_ARGS)[number],
  matchModeArg: (typeof MATCH_MODE_ARGS)[number],
  minUnix: number | undefined,
  maxUnix: number | undefined,
): {
  gameMode: string;
  matchMode: string;
  gameIds: Set<number>;
  matchIds: Set<number>;
  query: Record<string, string | number | undefined>;
} {
  const gameMode = gameModeWire(gameModeArg);
  const matchMode = matchModeArg;
  return {
    gameMode,
    matchMode,
    gameIds: acceptedGameModeIds(gameMode),
    matchIds: acceptedMatchModeIds(matchMode),
    query: {
      game_mode: gameMode,
      match_mode: matchMode,
      ...timeQuery(minUnix, maxUnix),
    },
  };
}

/** Read-only Deadlock stats from the community API. */
export const model = {
  type: "@jamesakeech/deadlock",
  version: "2026.12.10.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    hero: {
      description: "One Deadlock hero from /v1/assets/heroes",
      schema: HeroSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    rankTier: {
      description:
        "One rank tier from /v1/assets/ranks. Badge level is tier * 10 + subrank",
      schema: RankTierSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    player: {
      description:
        "Steam profile fields for a Deadlock player. Friend lists are not stored",
      schema: PlayerSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    search: {
      description:
        "The latest lookup: how many profiles were stored and whether the search was cut",
      schema: SearchSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    playerStats: {
      description:
        "Rolled-up rank and hero stats for one account under the sync filters",
      schema: PlayerStatsSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    heroStat: {
      description:
        "One account's stats on one hero. The match id list from the API is not stored",
      schema: HeroStatSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    match: {
      description:
        "One of the account's recent matches that passed the sync filters",
      schema: MatchSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    leaderboard: {
      description: "Summary of one regional or per-hero leaderboard pull",
      schema: LeaderboardSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    standing: {
      description:
        "One leaderboard row. possibleAccountIds is a name guess and can be wrong",
      schema: StandingSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    gameStats: {
      description:
        "Population averages from /v1/analytics/game-stats for one filter and bucket",
      schema: GameStatsSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    heroMeta: {
      description:
        "Population win/loss totals for one hero from /v1/analytics/hero-stats",
      schema: HeroMetaSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    heroes: {
      description:
        "Store the Deadlock hero catalog (id, name, role, tags). Read-only. " +
        "Re-runs replace the catalog and drop heroes the API no longer returns.",
      arguments: HeroesArgsSchema,
      execute: async (
        args: z.input<typeof HeroesArgsSchema>,
        ctx: MethodContext,
      ) => {
        const parsed = HeroesArgsSchema.parse(args);
        ctx.logger?.info("Fetching the Deadlock hero catalog", {
          onlyActive: parsed.onlyActive,
        });
        const settings = settingsFrom(ctx.globalArgs);
        const pace: Pace = { calls: 0 };
        const fetchedAt = new Date().toISOString();
        const heroes = await loadHeroes(
          settings,
          pace,
          ctx.signal,
          parsed.onlyActive,
        );
        const handles: DataHandle[] = [];
        const keep = new Set<string>();
        for (const hero of heroes) {
          const name = `hero-${hero.id}`;
          keep.add(name);
          handles.push(await write(ctx, "hero", name, { ...hero, fetchedAt }));
        }
        await dropStale(ctx, "hero", keep);
        ctx.logger?.info("Recorded {count} Deadlock heroes", {
          count: heroes.length,
        });
        return { dataHandles: handles };
      },
    },
    ranks: {
      description:
        "Store Deadlock rank tiers (Obscurus through Eternus) from /v1/assets/ranks. Read-only.",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: MethodContext) => {
        ctx.logger?.info("Fetching Deadlock rank tiers");
        const settings = settingsFrom(ctx.globalArgs);
        const pace: Pace = { calls: 0 };
        const fetchedAt = new Date().toISOString();
        const payload = await getJson(
          settings,
          pace,
          ctx.signal,
          "/v1/assets/ranks",
        );
        const handles: DataHandle[] = [];
        const keep = new Set<string>();
        for (const row of asRows(payload, "ranks")) {
          const tier = requiredInt(row, "tier", "rank tier");
          const images = asObject(row.images, "rank images");
          const name = `tier-${tier}`;
          keep.add(name);
          handles.push(
            await write(ctx, "rankTier", name, {
              tier,
              name: requiredString(row, "name", "rank tier"),
              color: requiredString(row, "color", "rank tier"),
              imageUrl: requiredString(images, "large", "rank images"),
              fetchedAt,
            }),
          );
        }
        await dropStale(ctx, "rankTier", keep);
        ctx.logger?.info("Recorded {count} Deadlock rank tiers", {
          count: handles.length,
        });
        return { dataHandles: handles };
      },
    },
    lookup: {
      description:
        "Resolve Steam profiles by persona name (query) or by 32-bit account id. " +
        "Stores one player per hit and a search summary. Does not store friend lists. Read-only.",
      arguments: LookupArgsSchema,
      execute: async (
        args: z.input<typeof LookupArgsSchema>,
        ctx: MethodContext,
      ) => {
        const parsed = LookupArgsSchema.parse(args);
        const query = parsed.query?.trim() ?? "";
        const ids = collectAccountIds(parsed.accountId, parsed.accountIds);
        if (query && ids.length > 0) {
          throw new DeadlockError("Pass query or accountId, not both");
        }
        if (!query && ids.length === 0) {
          throw new DeadlockError("Pass query or accountId");
        }
        if (ids.length > 8) {
          throw new DeadlockError("At most 8 account ids per call");
        }
        ctx.logger?.info("Looking up Deadlock profiles", {
          kind: query ? "query" : "accounts",
        });
        const settings = settingsFrom(ctx.globalArgs);
        const pace: Pace = { calls: 0 };
        const fetchedAt = new Date().toISOString();
        let rows: Record<string, unknown>[];
        let truncated = false;
        if (query) {
          rows = asRows(
            await getJson(
              settings,
              pace,
              ctx.signal,
              "/v1/players/steam-search",
              {
                search_query: query,
                limit: parsed.limit + 1,
              },
            ),
            "steam search",
          );
          truncated = rows.length > parsed.limit;
          rows = rows.slice(0, parsed.limit);
        } else {
          rows = asRows(
            await getJson(settings, pace, ctx.signal, "/v1/players/steam", {
              account_ids: ids.join(","),
            }),
            "steam profiles",
          );
        }
        const handles: DataHandle[] = [];
        const players: Player[] = [];
        for (const row of rows) {
          const player = parsePlayer(row, fetchedAt);
          players.push(player);
          handles.push(
            await write(ctx, "player", `player-${player.accountId}`, player),
          );
        }
        handles.push(
          await write(ctx, "search", "search", {
            kind: query ? "query" : "accounts",
            query: query || null,
            requestedAccountIds: query ? [] : ids,
            recorded: players.length,
            truncated,
            fetchedAt,
          }),
        );
        ctx.logger?.info("Recorded {count} Deadlock profiles", {
          count: players.length,
        });
        return { dataHandles: handles };
      },
    },
    sync: {
      description:
        "Pull rank, per-hero stats, and recent matches for up to eight Steam account ids. " +
        "Defaults to normal games in ranked and unranked. Player hero stats are lifetime " +
        "inside that filter; pass minUnixTimestamp to bound them. Match history is capped " +
        "by matchLimit and matchesTruncated says when older matches were left out. " +
        "Re-runs replace that account's stats and drop hero rows or matches no longer in the pull. Read-only.",
      arguments: SyncArgsSchema,
      execute: async (
        args: z.input<typeof SyncArgsSchema>,
        ctx: MethodContext,
      ) => {
        const parsed = SyncArgsSchema.parse(args);
        const ids = requireAccounts(
          collectAccountIds(parsed.accountId, parsed.accountIds),
        );
        ctx.logger?.info("Pulling Deadlock stats for {count} accounts", {
          count: ids.length,
        });
        const filters = statFilters(
          parsed.gameMode,
          parsed.matchMode,
          parsed.minUnixTimestamp,
          parsed.maxUnixTimestamp,
        );
        const settings = settingsFrom(ctx.globalArgs);
        const pace: Pace = { calls: 0 };
        const fetchedAt = new Date().toISOString();
        const names = heroNameMap(
          await loadHeroes(settings, pace, ctx.signal, false),
        );
        const rankNames = await loadRankNames(settings, pace, ctx.signal);
        const profiles = new Map<number, Player>();
        for (
          const row of asRows(
            await getJson(settings, pace, ctx.signal, "/v1/players/steam", {
              account_ids: ids.join(","),
            }),
            "steam profiles",
          )
        ) {
          const player = parsePlayer(row, fetchedAt);
          profiles.set(player.accountId, player);
        }
        const handles: DataHandle[] = [];
        for (const accountId of ids) {
          const profile = profiles.get(accountId);
          const heroRows = asRows(
            await getJson(
              settings,
              pace,
              ctx.signal,
              "/v1/players/hero-stats",
              { account_ids: String(accountId), ...filters.query },
            ),
            "hero stats",
          ).map((row) =>
            parseHeroStat(
              row,
              names,
              filters.gameMode,
              filters.matchMode,
              fetchedAt,
            )
          );
          const rankRow = asObject(
            await getJson(
              settings,
              pace,
              ctx.signal,
              `/v1/players/${accountId}/rank`,
            ),
            "rank",
          );
          const history = asRows(
            await getJson(
              settings,
              pace,
              ctx.signal,
              `/v1/players/${accountId}/match-history`,
            ),
            "match history",
          ).map((row) => parseMatch(row, names, fetchedAt));
          const matching = history.filter((match) => {
            if (
              !filters.gameIds.has(match.gameMode) ||
              !filters.matchIds.has(match.matchMode)
            ) {
              return false;
            }
            const started = Math.floor(Date.parse(match.startedAt) / 1000);
            if (
              parsed.minUnixTimestamp !== undefined &&
              started < parsed.minUnixTimestamp
            ) {
              return false;
            }
            if (
              parsed.maxUnixTimestamp !== undefined &&
              started > parsed.maxUnixTimestamp
            ) {
              return false;
            }
            return true;
          });
          matching.sort((a, b) =>
            Date.parse(b.startedAt) - Date.parse(a.startedAt)
          );
          const recorded = matching.slice(0, parsed.matchLimit);
          const badge = requiredInt(rankRow, "badge", "rank");
          const rankTier = requiredInt(rankRow, "rank", "rank");
          const subrank = requiredInt(rankRow, "subrank", "rank");
          const last = rankRow.last_match;
          let lastRankedMatchId: number | null = null;
          let lastRankedMatchAt: string | null = null;
          if (last != null) {
            const lastRow = asObject(last, "rank.last_match");
            lastRankedMatchId = requiredInt(
              lastRow,
              "match_id",
              "rank.last_match",
            );
            lastRankedMatchAt = isoFromUnix(
              requiredInt(lastRow, "start_time", "rank.last_match"),
            );
          }
          const totals = heroRows.reduce(
            (sum, row) => ({
              matches: sum.matches + row.matchesPlayed,
              wins: sum.wins + row.wins,
              losses: sum.losses + row.losses,
              kills: sum.kills + row.kills,
              deaths: sum.deaths + row.deaths,
              assists: sum.assists + row.assists,
              time: sum.time + row.timePlayedS,
            }),
            {
              matches: 0,
              wins: 0,
              losses: 0,
              kills: 0,
              deaths: 0,
              assists: 0,
              time: 0,
            },
          );
          const rankName = rankNames.get(rankTier) ??
            (rankTier === 0 ? "Obscurus" : `Tier ${rankTier}`);
          if (profile) {
            handles.push(
              await write(ctx, "player", `player-${accountId}`, profile),
            );
          }
          handles.push(
            await write(ctx, "playerStats", `stats-${accountId}`, {
              accountId,
              personaName: profile?.personaName ?? null,
              badge,
              rankTier,
              subrank,
              rankName,
              rankLabel: rankLabel(rankTier, subrank, rankName),
              lastRankedMatchId,
              lastRankedMatchAt,
              matchesPlayed: totals.matches,
              wins: totals.wins,
              losses: totals.losses,
              winRate: winRate(totals.wins, totals.matches),
              kills: totals.kills,
              deaths: totals.deaths,
              assists: totals.assists,
              kda: kda(
                totals.kills,
                totals.deaths,
                totals.assists,
                totals.matches,
              ),
              timePlayedS: totals.time,
              matchesAvailable: matching.length,
              matchesRecorded: recorded.length,
              matchesTruncated: matching.length > recorded.length,
              gameMode: filters.gameMode,
              matchMode: filters.matchMode,
              fetchedAt,
            }),
          );
          const heroKeep = new Set<string>();
          for (const row of heroRows) {
            const name = `hero-stat-${accountId}-${row.heroId}`;
            heroKeep.add(name);
            handles.push(await write(ctx, "heroStat", name, row));
          }
          await dropStale(ctx, "heroStat", heroKeep, `hero-stat-${accountId}-`);
          const matchKeep = new Set<string>();
          for (const match of recorded) {
            const name = `match-${accountId}-${match.matchId}`;
            matchKeep.add(name);
            handles.push(await write(ctx, "match", name, match));
          }
          await dropStale(ctx, "match", matchKeep, `match-${accountId}-`);
        }
        ctx.logger?.info("Recorded Deadlock stats for {count} accounts", {
          count: ids.length,
        });
        return { dataHandles: handles };
      },
    },
    leaderboard: {
      description:
        "Store one regional Deadlock leaderboard, or one hero's board when heroId is set. " +
        "Valve refreshes it about once an hour. truncated is true when the API returned more " +
        "rows than limit. possibleAccountIds is guessed from the persona name and can point " +
        "at the wrong account. Read-only.",
      arguments: LeaderboardArgsSchema,
      execute: async (
        args: z.input<typeof LeaderboardArgsSchema>,
        ctx: MethodContext,
      ) => {
        const parsed = LeaderboardArgsSchema.parse(args);
        ctx.logger?.info("Fetching the {region} Deadlock leaderboard", {
          region: parsed.region,
          heroId: parsed.heroId ?? null,
        });
        const settings = settingsFrom(ctx.globalArgs);
        const pace: Pace = { calls: 0 };
        const fetchedAt = new Date().toISOString();
        const names = heroNameMap(
          await loadHeroes(settings, pace, ctx.signal, false),
        );
        const scope = parsed.heroId === undefined
          ? "all"
          : String(parsed.heroId);
        const path = parsed.heroId === undefined
          ? `/v1/leaderboard/${parsed.region}`
          : `/v1/leaderboard/${parsed.region}/${parsed.heroId}`;
        const payload = asObject(
          await getJson(settings, pace, ctx.signal, path),
          "leaderboard",
        );
        const rows = asRows(payload.entries, "leaderboard");
        const truncated = rows.length > parsed.limit;
        const stored = rows.slice(0, parsed.limit);
        const summary = `lb-${parsed.region}-${scope}`;
        const handles: DataHandle[] = [
          await write(ctx, "leaderboard", summary, {
            region: parsed.region,
            heroId: parsed.heroId ?? null,
            recorded: stored.length,
            truncated,
            fetchedAt,
          }),
        ];
        const keep = new Set<string>();
        const standings: Array<Promise<DataHandle>> = [];
        stored.forEach((row, index) => {
          const topHeroIds = intList(row, "top_hero_ids", "leaderboard entry");
          const name = `standing-${parsed.region}-${scope}-${index}`;
          keep.add(name);
          standings.push(write(ctx, "standing", name, {
            region: parsed.region,
            heroId: parsed.heroId ?? null,
            place: optionalInt(row, "rank", "leaderboard entry"),
            index,
            accountName: optionalString(
              row,
              "account_name",
              "leaderboard entry",
            ),
            possibleAccountIds: intList(
              row,
              "possible_account_ids",
              "leaderboard entry",
            ),
            topHeroIds,
            topHeroNames: topHeroIds.map((id) => names.get(id) ?? null),
            truncated,
            fetchedAt,
          }));
        });
        handles.push(...await Promise.all(standings));
        await dropStale(
          ctx,
          "standing",
          keep,
          `standing-${parsed.region}-${scope}-`,
        );
        ctx.logger?.info("Recorded {count} Deadlock leaderboard rows", {
          count: stored.length,
        });
        return { dataHandles: handles };
      },
    },
    gameStats: {
      description:
        "Pull population game stats and per-hero win rates from /v1/analytics/game-stats " +
        "and /v1/analytics/hero-stats. Defaults to normal games, ranked and unranked, over " +
        "the API's trailing 30 days. Pass minUnixTimestamp or maxUnixTimestamp to override " +
        "that window. A null timestamp on the record means that bound was not sent. Read-only.",
      arguments: GameStatsArgsSchema,
      execute: async (
        args: z.input<typeof GameStatsArgsSchema>,
        ctx: MethodContext,
      ) => {
        const parsed = GameStatsArgsSchema.parse(args);
        ctx.logger?.info("Fetching Deadlock population stats", {
          gameMode: parsed.gameMode,
          matchMode: parsed.matchMode,
        });
        const filters = statFilters(
          parsed.gameMode,
          parsed.matchMode,
          parsed.minUnixTimestamp,
          parsed.maxUnixTimestamp,
        );
        const settings = settingsFrom(ctx.globalArgs);
        const pace: Pace = { calls: 0 };
        const fetchedAt = new Date().toISOString();
        const names = heroNameMap(
          await loadHeroes(settings, pace, ctx.signal, false),
        );
        const slug = filterKey(filters.gameMode, filters.matchMode);
        const gameRows = asRows(
          await getJson(
            settings,
            pace,
            ctx.signal,
            "/v1/analytics/game-stats",
            {
              bucket: "no_bucket",
              ...filters.query,
            },
          ),
          "game stats",
        );
        if (gameRows.length === 0) {
          throw new DeadlockError(
            "Deadlock returned no game stats for these filters. Widen the time window or the mode.",
          );
        }
        const handles: DataHandle[] = [];
        const gameKeep = new Set<string>();
        for (const row of gameRows) {
          const where = "game stats";
          const bucket = requiredInt(row, "bucket", where);
          const name = `game-${slug}-${bucket}`;
          if (gameKeep.has(name)) {
            throw new DeadlockError(
              `Deadlock returned two game-stats rows for bucket ${bucket}`,
            );
          }
          gameKeep.add(name);
          handles.push(
            await write(ctx, "gameStats", name, {
              gameMode: filters.gameMode,
              matchMode: filters.matchMode,
              bucket,
              minUnixTimestamp: parsed.minUnixTimestamp ?? null,
              maxUnixTimestamp: parsed.maxUnixTimestamp ?? null,
              totalMatches: requiredInt(row, "total_matches", where),
              totalPlayers: requiredInt(row, "total_players", where),
              avgDurationS: requiredNumber(row, "avg_duration_s", where),
              avgKills: requiredNumber(row, "avg_kills", where),
              avgDeaths: requiredNumber(row, "avg_deaths", where),
              avgAssists: requiredNumber(row, "avg_assists", where),
              avgKdRatio: requiredNumber(row, "avg_kd_ratio", where),
              avgNetWorth: requiredNumber(row, "avg_net_worth", where),
              avgLastHits: requiredNumber(row, "avg_last_hits", where),
              avgDenies: requiredNumber(row, "avg_denies", where),
              avgPlayerDamage: requiredNumber(row, "avg_player_damage", where),
              avgPlayerDamageTaken: requiredNumber(
                row,
                "avg_player_damage_taken",
                where,
              ),
              avgBossDamage: requiredNumber(row, "avg_boss_damage", where),
              avgAccuracy: requiredNumber(row, "avg_accuracy", where),
              avgEndingLevel: requiredNumber(row, "avg_ending_level", where),
              avgCreepKills: requiredNumber(row, "avg_creep_kills", where),
              avgNeutralKills: requiredNumber(row, "avg_neutral_kills", where),
              abandonRate: requiredNumber(row, "abandon_rate", where),
              midBossKillRate: requiredNumber(row, "mid_boss_kill_rate", where),
              team0Wins: requiredInt(row, "team0_wins", where),
              team1Wins: requiredInt(row, "team1_wins", where),
              fetchedAt,
            }),
          );
        }
        await dropStale(ctx, "gameStats", gameKeep, `game-${slug}-`);
        const metaKeep = new Set<string>();
        for (
          const row of asRows(
            await getJson(
              settings,
              pace,
              ctx.signal,
              "/v1/analytics/hero-stats",
              filters.query,
            ),
            "hero population stats",
          )
        ) {
          const where = "hero population stats";
          const heroId = requiredInt(row, "hero_id", where);
          const wins = requiredInt(row, "wins", where);
          const matches = requiredInt(row, "matches", where);
          const name = `meta-${slug}-${heroId}`;
          metaKeep.add(name);
          handles.push(
            await write(ctx, "heroMeta", name, {
              heroId,
              heroName: names.get(heroId) ?? null,
              bucket: requiredInt(row, "bucket", where),
              gameMode: filters.gameMode,
              matchMode: filters.matchMode,
              wins,
              losses: requiredInt(row, "losses", where),
              matches,
              winRate: winRate(wins, matches),
              totalKills: requiredInt(row, "total_kills", where),
              totalDeaths: requiredInt(row, "total_deaths", where),
              totalAssists: requiredInt(row, "total_assists", where),
              totalNetWorth: requiredInt(row, "total_net_worth", where),
              totalLastHits: requiredInt(row, "total_last_hits", where),
              totalDenies: requiredInt(row, "total_denies", where),
              totalPlayerDamage: requiredInt(row, "total_player_damage", where),
              totalPlayerDamageTaken: requiredInt(
                row,
                "total_player_damage_taken",
                where,
              ),
              fetchedAt,
            }),
          );
        }
        await dropStale(ctx, "heroMeta", metaKeep, `meta-${slug}-`);
        ctx.logger?.info(
          "Recorded Deadlock population stats for {count} heroes",
          {
            count: metaKeep.size,
          },
        );
        return { dataHandles: handles };
      },
    },
  },
};
