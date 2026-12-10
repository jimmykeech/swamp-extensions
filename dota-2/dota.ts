/**
 * Dota 2 player stats from the OpenDota API, plus the live player count from
 * Steam (app 570).
 *
 * Reads a public profile's rank, MMR, win/loss, averages, recent matches,
 * hero pool, and teammates. Match scoreboards and persona search are included.
 * Requests are GET-only. An OpenDota key is optional. A Steam key is used only
 * to resolve a steamcommunity.com/id vanity name.
 *
 * @module
 */
import { z } from "npm:zod@4";

const DOTA_APP_ID = 570;
/** SteamID64 = Steam32 account id + this Valve constant. */
const STEAM64_BASE = 76561197960265728n;
const DEFAULT_OPEN_DOTA = "https://api.opendota.com/api";
const DEFAULT_STEAM = "https://api.steampowered.com";
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; swamp-dota-2/1.0; +https://github.com/jimmykeech/swamp-extensions)";

const POPULATION = "ISteamUserStats/GetNumberOfCurrentPlayers/v1";
const RESOLVE = "ISteamUser/ResolveVanityURL/v1";

const MEDALS = [
  "",
  "Herald",
  "Guardian",
  "Crusader",
  "Archon",
  "Legend",
  "Ancient",
  "Divine",
  "Immortal",
];

const GAME_MODES: Record<number, string> = {
  0: "Unknown",
  1: "All Pick",
  2: "Captains Mode",
  3: "Random Draft",
  4: "Single Draft",
  5: "All Random",
  6: "Intro",
  7: "Diretide",
  8: "Reverse Captains Mode",
  9: "The Greeviling",
  10: "Tutorial",
  11: "Mid Only",
  12: "Least Played",
  13: "Limited Heroes",
  14: "Compendium",
  15: "Custom",
  16: "Captains Draft",
  17: "Balanced Draft",
  18: "Ability Draft",
  19: "Event",
  20: "All Random Deathmatch",
  21: "1v1 Mid",
  22: "All Draft",
  23: "Turbo",
  24: "Mutation",
  25: "Coaches Challenge",
};

const LOBBY_TYPES: Record<number, string> = {
  0: "Unranked",
  1: "Practice",
  2: "Tournament",
  3: "Tutorial",
  4: "Co-op bots",
  5: "Legacy team ranked",
  6: "Legacy solo ranked",
  7: "Ranked",
  8: "1v1 Mid",
  9: "Battle Cup",
  12: "Event",
};

const LANE_ROLES: Record<number, string> = {
  1: "Safe lane",
  2: "Mid lane",
  3: "Off lane",
  4: "Jungle",
};

const PlayerField = z.string().min(1).describe(
  "Steam32 account id, SteamID64, or a profile URL from opendota.com, " +
    "dotabuff.com, stratz.com, or steamcommunity.com. A " +
    "steamcommunity.com/id vanity name needs steamApiKey",
);

/** Global arguments for every Dota 2 method. */
const GlobalArgsSchema = z.object({
  apiKey: z.string().min(1).meta({ sensitive: true }).optional().describe(
    "OpenDota API key from https://www.opendota.com/api-keys. Public reads " +
      "work without it. Supply it with ${{ vault.get('<vault>', '<key>') }} " +
      "to raise the rate limit",
  ),
  steamApiKey: z.string().min(1).meta({ sensitive: true }).optional().describe(
    "Steam Web API key from https://steamcommunity.com/dev/apikey. Used only " +
      "to resolve a steamcommunity.com/id vanity name. Supply it with " +
      "${{ vault.get('<vault>', '<key>') }}",
  ),
  baseUrl: z.string().min(1).default(DEFAULT_OPEN_DOTA).describe(
    "OpenDota API origin, including the /api prefix and without a trailing slash",
  ),
  steamBaseUrl: z.string().min(1).default(DEFAULT_STEAM).describe(
    "Steam Web API origin, without a trailing slash",
  ),
  userAgent: z.string().min(1).default(DEFAULT_USER_AGENT).describe(
    "User-Agent sent on each request",
  ),
  requestSpacingMs: z.number().int().min(0).max(5000).default(1000).describe(
    "Milliseconds to wait before each API call after the first in a run",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

function windowShape(options: {
  limitMax: number;
  limitDefault?: number;
  limitDescription: string;
  significant: "default-true" | "optional";
}) {
  const limit = z.number().int().min(1).max(options.limitMax);
  const significant = options.significant === "default-true"
    ? z.boolean().default(true).describe(
      "Count standard matches. Set false to include Turbo, Ability Draft, " +
        "and other modes OpenDota marks non-significant",
    )
    : z.boolean().optional().describe(
      "Set this to read match history instead of the recent list. True " +
        "counts standard matches. False includes Turbo and other " +
        "non-standard modes",
    );
  return {
    limit:
      (options.limitDefault === undefined
        ? limit.optional()
        : limit.default(options.limitDefault)).describe(
          options.limitDescription,
        ),
    offset: z.number().int().min(0).max(5000).default(0).describe(
      "How many matches to skip before this window",
    ),
    date: z.number().int().min(1).max(3650).optional().describe(
      "Only matches from this many days ago through today",
    ),
    gameMode: z.number().int().min(0).max(30).optional().describe(
      "Dota 2 game mode id. 22 is All Draft, 23 is Turbo, and 2 is Captains Mode",
    ),
    lobbyType: z.number().int().min(0).max(15).optional().describe(
      "Lobby type id. 7 is ranked and 0 is unranked",
    ),
    heroId: z.number().int().min(1).max(200).optional().describe(
      "Only matches on this hero id",
    ),
    laneRole: z.number().int().min(1).max(4).optional().describe(
      "Lane role. 1 is safe lane, 2 is mid, 3 is off lane, and 4 is jungle",
    ),
    significant,
    win: z.boolean().optional().describe(
      "Set true for wins or false for losses",
    ),
  };
}

const StatsArgs = z.object({
  player: PlayerField,
  ...windowShape({
    limitMax: 100,
    limitDescription:
      "How many of the latest matches to aggregate. Omit it for the career OpenDota keeps",
    significant: "default-true",
  }),
});

const MatchesArgs = z.object({
  player: PlayerField,
  ...windowShape({
    limitMax: 100,
    limitDefault: 20,
    limitDescription:
      "How many matches to store. Up to 20 with no other filter uses recent " +
      "matches, which include gold, experience, and damage. A longer list " +
      "or any filter uses match history, and those columns may be empty",
    significant: "optional",
  }),
});

const HeroesArgs = z.object({
  player: PlayerField,
  ...windowShape({
    limitMax: 10000,
    limitDescription:
      "How many of the latest matches to include. Omit it for the career OpenDota keeps. Every hero in that window is stored",
    significant: "default-true",
  }),
});

const PeersArgs = z.object({
  player: PlayerField,
  ...windowShape({
    limitMax: 10000,
    limitDescription:
      "How many of the latest matches to include. Omit it for the career OpenDota keeps. The 50 teammates with the most games in that window are stored",
    significant: "default-true",
  }),
});

const SearchArgs = z.object({
  query: z.string().min(1).max(80).describe(
    "Persona name to search for on OpenDota",
  ),
  limit: z.number().int().min(1).max(50).default(10).describe(
    "How many of the closest name matches to store",
  ),
});

const MatchArgs = z.object({
  matchId: z.number().int().positive().describe(
    "Dota 2 match id",
  ),
});

const PopulationSchema = z.object({
  appId: z.number().int(),
  playerCount: z.number().int(),
  fetchedAt: z.iso.datetime(),
});

const SearchSummarySchema = z.object({
  query: z.string(),
  count: z.number().int(),
  available: z.number().int(),
  truncated: z.boolean().describe(
    "True when OpenDota returned more players than this record stored",
  ),
  fetchedAt: z.iso.datetime(),
});

const SearchHitSchema = z.object({
  query: z.string(),
  accountId: z.string(),
  steamId: z.string(),
  personaName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  similarity: z.number().nullable(),
  lastMatchAt: z.iso.datetime().nullable(),
  fetchedAt: z.iso.datetime(),
});

const TotalSchema = z.object({
  field: z.string(),
  games: z.number().int(),
  sum: z.number(),
  average: z.number().nullable(),
});

const PlayerStatsSchema = z.object({
  accountId: z.string(),
  steamId: z.string(),
  personaName: z.string().nullable(),
  proName: z.string().nullable(),
  profileUrl: z.string().nullable(),
  opendotaUrl: z.string(),
  avatarUrl: z.string().nullable(),
  country: z.string().nullable(),
  plus: z.boolean(),
  lastLogin: z.iso.datetime().nullable(),
  rankTier: z.number().int().nullable(),
  rankName: z.string().nullable(),
  leaderboardRank: z.number().int().nullable(),
  mmrEstimate: z.number().nullable(),
  computedMmr: z.number().nullable(),
  computedMmrTurbo: z.number().nullable(),
  wins: z.number().int(),
  losses: z.number().int(),
  games: z.number().int(),
  winPercent: z.number().nullable(),
  averageKills: z.number().nullable(),
  averageDeaths: z.number().nullable(),
  averageAssists: z.number().nullable(),
  kda: z.number().nullable(),
  goldPerMin: z.number().nullable(),
  xpPerMin: z.number().nullable(),
  lastHits: z.number().nullable(),
  denies: z.number().nullable(),
  heroDamage: z.number().nullable(),
  towerDamage: z.number().nullable(),
  heroHealing: z.number().nullable(),
  averageDurationSeconds: z.number().nullable(),
  limit: z.number().int().nullable(),
  offset: z.number().int(),
  dateDays: z.number().int().nullable(),
  gameMode: z.number().int().nullable(),
  lobbyType: z.number().int().nullable(),
  heroId: z.number().int().nullable(),
  laneRole: z.number().int().nullable(),
  significant: z.boolean(),
  winFilter: z.enum(["any", "win", "loss"]),
  totals: z.array(TotalSchema),
  fetchedAt: z.iso.datetime(),
});

const WindowSummary = {
  limit: z.number().int().nullable(),
  offset: z.number().int(),
  dateDays: z.number().int().nullable(),
  gameMode: z.number().int().nullable(),
  lobbyType: z.number().int().nullable(),
  heroId: z.number().int().nullable(),
  laneRole: z.number().int().nullable(),
  significant: z.boolean().nullable(),
  winFilter: z.enum(["any", "win", "loss"]),
  fetchedAt: z.iso.datetime(),
};

const MatchSummarySchema = z.object({
  accountId: z.string(),
  steamId: z.string(),
  source: z.enum(["recent", "history"]),
  count: z.number().int(),
  truncated: z.boolean().describe(
    "True when more matches were returned than this record stored",
  ),
  ...WindowSummary,
});

const PlayerGameSchema = z.object({
  accountId: z.string(),
  matchId: z.string(),
  heroId: z.number().int().nullable(),
  heroName: z.string().nullable(),
  team: z.enum(["radiant", "dire"]),
  playerSlot: z.number().int(),
  won: z.boolean().nullable(),
  kills: z.number().int().nullable(),
  deaths: z.number().int().nullable(),
  assists: z.number().int().nullable(),
  kda: z.number().nullable(),
  durationSeconds: z.number().int().nullable(),
  startedAt: z.iso.datetime().nullable(),
  gameMode: z.number().int().nullable(),
  gameModeName: z.string().nullable(),
  lobbyType: z.number().int().nullable(),
  lobbyName: z.string().nullable(),
  goldPerMin: z.number().int().nullable(),
  xpPerMin: z.number().int().nullable(),
  lastHits: z.number().int().nullable(),
  denies: z.number().int().nullable(),
  heroDamage: z.number().int().nullable(),
  towerDamage: z.number().int().nullable(),
  heroHealing: z.number().int().nullable(),
  laneRole: z.number().int().nullable(),
  laneRoleName: z.string().nullable(),
  partySize: z.number().int().nullable(),
  leaverStatus: z.number().int().nullable(),
  averageRank: z.number().int().nullable(),
  averageRankName: z.string().nullable(),
  fetchedAt: z.iso.datetime(),
});

const HeroSummarySchema = z.object({
  accountId: z.string(),
  steamId: z.string(),
  count: z.number().int(),
  ...WindowSummary,
});

const PlayerHeroSchema = z.object({
  accountId: z.string(),
  heroId: z.number().int(),
  heroName: z.string().nullable(),
  games: z.number().int(),
  wins: z.number().int(),
  winPercent: z.number().nullable(),
  lastPlayedAt: z.iso.datetime().nullable(),
  withGames: z.number().int().nullable(),
  withWins: z.number().int().nullable(),
  againstGames: z.number().int().nullable(),
  againstWins: z.number().int().nullable(),
  fetchedAt: z.iso.datetime(),
});

const PeerSummarySchema = z.object({
  accountId: z.string(),
  steamId: z.string(),
  count: z.number().int(),
  truncated: z.boolean().describe(
    "True when more than 50 teammates were returned",
  ),
  ...WindowSummary,
});

const PeerSchema = z.object({
  accountId: z.string(),
  peerAccountId: z.string(),
  steamId: z.string(),
  personaName: z.string().nullable(),
  proName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  games: z.number().int(),
  wins: z.number().int(),
  winPercent: z.number().nullable(),
  withGames: z.number().int().nullable(),
  withWins: z.number().int().nullable(),
  againstGames: z.number().int().nullable(),
  againstWins: z.number().int().nullable(),
  withGoldPerMin: z.number().nullable(),
  withXpPerMin: z.number().nullable(),
  lastPlayedAt: z.iso.datetime().nullable(),
  fetchedAt: z.iso.datetime(),
});

const MatchSchema = z.object({
  matchId: z.string(),
  durationSeconds: z.number().int().nullable(),
  startedAt: z.iso.datetime().nullable(),
  radiantWin: z.boolean().nullable(),
  radiantScore: z.number().int().nullable(),
  direScore: z.number().int().nullable(),
  gameMode: z.number().int().nullable(),
  gameModeName: z.string().nullable(),
  lobbyType: z.number().int().nullable(),
  lobbyName: z.string().nullable(),
  firstBloodSeconds: z.number().int().nullable(),
  cluster: z.number().int().nullable(),
  region: z.number().int().nullable(),
  patch: z.number().int().nullable(),
  playerCount: z.number().int(),
  truncated: z.boolean().describe(
    "True when the scoreboard had more than 24 players",
  ),
  opendotaUrl: z.string(),
  fetchedAt: z.iso.datetime(),
});

const MatchLineSchema = z.object({
  matchId: z.string(),
  accountId: z.string().nullable(),
  steamId: z.string().nullable(),
  personaName: z.string().nullable(),
  proName: z.string().nullable(),
  heroId: z.number().int().nullable(),
  heroName: z.string().nullable(),
  team: z.enum(["radiant", "dire"]),
  playerSlot: z.number().int(),
  won: z.boolean().nullable(),
  kills: z.number().int().nullable(),
  deaths: z.number().int().nullable(),
  assists: z.number().int().nullable(),
  kda: z.number().nullable(),
  goldPerMin: z.number().int().nullable(),
  xpPerMin: z.number().int().nullable(),
  lastHits: z.number().int().nullable(),
  denies: z.number().int().nullable(),
  heroDamage: z.number().int().nullable(),
  towerDamage: z.number().int().nullable(),
  heroHealing: z.number().int().nullable(),
  level: z.number().int().nullable(),
  netWorth: z.number().int().nullable(),
  laneRole: z.number().int().nullable(),
  laneRoleName: z.string().nullable(),
  leaverStatus: z.number().int().nullable(),
  fetchedAt: z.iso.datetime(),
});

type Total = z.infer<typeof TotalSchema>;
type PlayerGame = z.infer<typeof PlayerGameSchema>;
type PlayerHero = z.infer<typeof PlayerHeroSchema>;
type Peer = z.infer<typeof PeerSchema>;
type MatchLine = z.infer<typeof MatchLineSchema>;

type Logger = {
  info: (msg: string, props?: Record<string, unknown>) => void;
  warning?: (msg: string, props?: Record<string, unknown>) => void;
};

type ExecContext = {
  globalArgs: GlobalArgs;
  logger?: Logger;
  signal?: AbortSignal;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
};

type DataHandle = { name: string };
type Pace = { calls: number };

type WindowInput = {
  limit?: number;
  offset?: number;
  date?: number;
  gameMode?: number;
  lobbyType?: number;
  heroId?: number;
  laneRole?: number;
  significant?: boolean;
  win?: boolean;
};

type Window = {
  limit?: number;
  offset: number;
  date?: number;
  gameMode?: number;
  lobbyType?: number;
  heroId?: number;
  laneRole?: number;
  significant?: boolean;
  win?: boolean;
  recent: boolean;
};

type Profile = {
  accountId: string;
  steamId: string;
  personaName: string | null;
  proName: string | null;
  profileUrl: string | null;
  avatarUrl: string | null;
  country: string | null;
  plus: boolean;
  lastLogin: string | null;
  rankTier: number | null;
  rankName: string | null;
  leaderboardRank: number | null;
  mmrEstimate: number | null;
  computedMmr: number | null;
  computedMmrTurbo: number | null;
};

type WinLoss = { wins: number; losses: number };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function finite(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function whole(value: unknown): number | null {
  const n = finite(value);
  return n === null ? null : Math.trunc(n);
}

function positiveInt(value: unknown): number | null {
  const n = whole(value);
  if (n === null || n <= 0) return null;
  return n;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function flag(value: unknown): boolean | null {
  if (value === true || value === false) return value;
  return null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function rounded(value: unknown): number | null {
  const n = finite(value);
  return n === null ? null : round2(n);
}

function percentOf(
  numerator: number | null,
  denominator: number | null,
): number | null {
  if (numerator === null || denominator === null || denominator <= 0) {
    return null;
  }
  return round2((numerator / denominator) * 100);
}

function kdaOf(
  kills: number | null,
  deaths: number | null,
  assists: number | null,
): number | null {
  if (kills === null || deaths === null || assists === null) return null;
  if (deaths === 0) return round2(kills + assists);
  return round2((kills + assists) / deaths);
}

/** OpenDota rank_tier: tens digit is the medal, ones digit is the star. */
function rankName(tier: number | null): string | null {
  if (tier === null) return null;
  const medal = Math.floor(tier / 10);
  const star = tier % 10;
  const name = MEDALS[medal];
  if (!name) return null;
  if (medal >= 8) return "Immortal";
  if (star < 1 || star > 5) return name;
  return `${name} ${star}`;
}

function named(
  table: Record<number, string>,
  id: number | null,
  prefix: string,
): string | null {
  if (id === null) return null;
  return table[id] ?? `${prefix} ${id}`;
}

/** Steam returns unix seconds. Zero and missing values mean "not set". */
function unixToIso(value: unknown): string | null {
  const n = finite(value);
  if (n === null || n <= 0) return null;
  const ms = n > 10_000_000_000 ? n : n * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isoOrNull(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function summarize(body: string): string {
  const trimmed = body.trim().replace(/\s+/g, " ");
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}

function redact(body: string, ctx: ExecContext): string {
  let out = body;
  for (const key of [ctx.globalArgs.apiKey, ctx.globalArgs.steamApiKey]) {
    if (key && key.length > 0) out = out.split(key).join("[redacted]");
  }
  return out.replace(/([?&](?:key|api_key)=)[^&\s"']+/gi, "$1[redacted]");
}

function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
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

function instanceToken(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(
    /^-+|-+$/g,
    "",
  );
  return slug.length > 0 ? slug.slice(0, 80) : "unknown";
}

function permanent(message: string): Error {
  return new Error(`${message} (permanent)`);
}

function steam64FromAccount(accountId: string): string {
  return (BigInt(accountId) + STEAM64_BASE).toString();
}

function accountFromSteam64(steamId: string): string {
  if (!/^\d{17}$/.test(steamId)) {
    throw permanent(`SteamID64 ${steamId} must be 17 digits`);
  }
  const id = BigInt(steamId);
  if (id <= STEAM64_BASE) {
    throw permanent(`SteamID64 ${steamId} is outside the Dota account range`);
  }
  const account = id - STEAM64_BASE;
  if (account <= 0n || account > 0xffffffffn) {
    throw permanent(`SteamID64 ${steamId} is outside the Dota account range`);
  }
  return account.toString();
}

function accountFromValue(value: unknown): string | null {
  const n = whole(value);
  if (n === null || n <= 0 || n >= 4294967295) return null;
  return String(n);
}

/**
 * Turn an account id, SteamID64, or a public profile URL into a lookup.
 * A bare vanity token is returned for ResolveVanityURL.
 */
function identifyPlayer(
  input: string,
): { accountId: string } | { vanity: string } {
  const trimmed = input.trim();
  const site = trimmed.match(
    /(?:opendota\.com|dotabuff\.com|stratz\.com)\/players\/(\d+)/i,
  );
  if (site) return { accountId: accountFromSteamOr32(site[1]) };
  const profile = trimmed.match(
    /steamcommunity\.com\/profiles\/(\d{17})(?:\/|$|\?|#)/i,
  );
  if (profile) return { accountId: accountFromSteam64(profile[1]) };
  const vanityUrl = trimmed.match(/steamcommunity\.com\/id\/([^/?#]+)/i);
  if (vanityUrl) {
    let vanity = vanityUrl[1];
    try {
      vanity = decodeURIComponent(vanity);
    } catch {
      // Keep the raw path segment when it is not valid percent-encoding.
    }
    return { vanity };
  }
  if (/^\d{17}$/.test(trimmed)) {
    return { accountId: accountFromSteam64(trimmed) };
  }
  if (/^[1-9]\d{0,9}$/.test(trimmed)) {
    const id = BigInt(trimmed);
    if (id > 0n && id <= 0xffffffffn) return { accountId: id.toString() };
  }
  if (/^[A-Za-z0-9_-]{2,64}$/.test(trimmed)) return { vanity: trimmed };
  throw permanent(
    `Cannot read a Dota account id or SteamID64 from "${trimmed.slice(0, 80)}"`,
  );
}

/** Profile URLs use a Steam32 id. A 17-digit path segment is a SteamID64. */
function accountFromSteamOr32(raw: string): string {
  if (/^\d{17}$/.test(raw)) return accountFromSteam64(raw);
  if (/^[1-9]\d{0,9}$/.test(raw)) {
    const id = BigInt(raw);
    if (id > 0n && id <= 0xffffffffn) return id.toString();
  }
  throw permanent(
    `Account id ${raw.slice(0, 32)} is outside the Steam32 range`,
  );
}

function opendotaUrl(accountId: string): string {
  return `https://www.opendota.com/players/${accountId}`;
}

function fillWindow(args: WindowInput, limit: number | undefined): Window {
  return {
    limit,
    offset: args.offset ?? 0,
    date: args.date,
    gameMode: args.gameMode,
    lobbyType: args.lobbyType,
    heroId: args.heroId,
    laneRole: args.laneRole,
    significant: args.significant,
    win: args.win,
    recent: false,
  };
}

function statsWindow(args: WindowInput): Window {
  const window = fillWindow(args, args.limit);
  window.significant = args.significant ?? true;
  return window;
}

function matchesWindow(args: WindowInput): Window {
  const limit = args.limit ?? 20;
  const offset = args.offset ?? 0;
  const recent = limit <= 20 && offset === 0 && args.date == null &&
    args.gameMode == null && args.lobbyType == null && args.heroId == null &&
    args.laneRole == null && args.significant == null && args.win == null;
  return {
    limit,
    offset,
    date: args.date,
    gameMode: args.gameMode,
    lobbyType: args.lobbyType,
    heroId: args.heroId,
    laneRole: args.laneRole,
    significant: args.significant ?? (recent ? undefined : true),
    win: args.win,
    recent,
  };
}

function windowQuery(window: Window): Record<string, string> {
  const query: Record<string, string> = {};
  if (window.limit != null) query.limit = String(window.limit);
  if (window.offset > 0) query.offset = String(window.offset);
  if (window.date != null) query.date = String(window.date);
  if (window.gameMode != null) query.game_mode = String(window.gameMode);
  if (window.lobbyType != null) query.lobby_type = String(window.lobbyType);
  if (window.heroId != null) query.hero_id = String(window.heroId);
  if (window.laneRole != null) query.lane_role = String(window.laneRole);
  if (window.significant === false) query.significant = "0";
  else if (window.significant === true) query.significant = "1";
  if (window.win === true) query.win = "1";
  else if (window.win === false) query.win = "0";
  return query;
}

function windowSuffix(
  window: Window,
  bareLimit: number | undefined,
  historyToken: boolean,
): string {
  if (window.recent) return "";
  const parts: string[] = [];
  if (historyToken) parts.push("history");
  if (window.limit !== bareLimit) parts.push(`n${window.limit ?? "all"}`);
  if (window.offset !== 0) parts.push(`o${window.offset}`);
  if (window.date != null) parts.push(`d${window.date}`);
  if (window.gameMode != null) parts.push(`m${window.gameMode}`);
  if (window.lobbyType != null) parts.push(`l${window.lobbyType}`);
  if (window.heroId != null) parts.push(`h${window.heroId}`);
  if (window.laneRole != null) parts.push(`r${window.laneRole}`);
  if (window.significant === false) parts.push("allmodes");
  if (window.win === true) parts.push("wins");
  else if (window.win === false) parts.push("losses");
  if (parts.length === 0) return "";
  return `-${parts.join("-")}`;
}

function windowFields(window: Window) {
  return {
    limit: window.limit ?? null,
    offset: window.offset,
    dateDays: window.date ?? null,
    gameMode: window.gameMode ?? null,
    lobbyType: window.lobbyType ?? null,
    heroId: window.heroId ?? null,
    laneRole: window.laneRole ?? null,
    significant: window.significant ?? null,
    winFilter: window.win === true
      ? "win" as const
      : window.win === false
      ? "loss" as const
      : "any" as const,
  };
}

function teamOf(slot: number): "radiant" | "dire" {
  return slot < 128 ? "radiant" : "dire";
}

function wonOf(slot: number, radiantWin: boolean | null): boolean | null {
  if (radiantWin === null) return null;
  return slot < 128 ? radiantWin : !radiantWin;
}

function averageOf(sum: number | null, games: number | null): number | null {
  if (sum === null || games === null || games <= 0) return null;
  return round2(sum / games);
}

function parsePopulation(payload: unknown): number {
  const response = asRecord(asRecord(payload)?.response);
  const count = whole(response?.player_count);
  if (response?.result !== 1 || count === null) {
    throw permanent("Steam player-count response has no player_count");
  }
  return count;
}

function parseProfile(payload: unknown, requestedId: string): Profile {
  const root = asRecord(payload);
  if (!root) throw permanent("OpenDota player response was not an object");
  const error = text(root.error);
  if (error) throw permanent(`OpenDota player lookup failed: ${error}`);
  const profile = asRecord(root.profile);
  const accountId = accountFromValue(profile?.account_id);
  if (!profile || !accountId) {
    throw permanent(`OpenDota has no profile for account ${requestedId}`);
  }
  const reportedSteam = text(profile.steamid);
  const steamId = reportedSteam && /^\d{17}$/.test(reportedSteam)
    ? reportedSteam
    : steam64FromAccount(accountId);
  const rankTier = positiveInt(root.rank_tier);
  const estimate = asRecord(root.mmr_estimate);
  return {
    accountId,
    steamId,
    personaName: text(profile.personaname),
    proName: text(profile.name),
    profileUrl: text(profile.profileurl),
    avatarUrl: text(profile.avatarfull),
    country: text(profile.loccountrycode),
    plus: profile.plus === true,
    lastLogin: isoOrNull(profile.last_login),
    rankTier,
    rankName: rankName(rankTier),
    leaderboardRank: positiveInt(root.leaderboard_rank),
    mmrEstimate: rounded(estimate?.estimate),
    computedMmr: rounded(root.computed_mmr),
    computedMmrTurbo: rounded(root.computed_mmr_turbo),
  };
}

function parseWinLoss(payload: unknown): WinLoss {
  const root = asRecord(payload);
  const error = text(root?.error);
  if (error) throw permanent(`OpenDota win/loss failed: ${error}`);
  const wins = whole(root?.win);
  const losses = whole(root?.lose);
  if (wins === null || losses === null || wins < 0 || losses < 0) {
    throw permanent("OpenDota win/loss response has no win and lose");
  }
  return { wins, losses };
}

function parseTotals(payload: unknown): Total[] {
  if (!Array.isArray(payload)) {
    const error = text(asRecord(payload)?.error);
    throw permanent(
      error
        ? `OpenDota totals failed: ${error}`
        : "OpenDota totals response was not a list",
    );
  }
  const totals: Total[] = [];
  for (const row of payload) {
    const record = asRecord(row);
    const field = text(record?.field);
    const games = whole(record?.n);
    const sum = finite(record?.sum);
    if (!field || games === null || games < 0 || sum === null) continue;
    totals.push({
      field,
      games,
      sum,
      average: games > 0 ? round2(sum / games) : null,
    });
  }
  return totals;
}

function totalAverage(totals: Total[], field: string): number | null {
  const row = totals.find((total) => total.field === field);
  return row ? row.average : null;
}

function parseHeroNames(payload: unknown): Map<number, string> {
  if (!Array.isArray(payload)) {
    throw permanent("OpenDota hero list was not a list");
  }
  const names = new Map<number, string>();
  for (const row of payload) {
    const record = asRecord(row);
    const id = positiveInt(record?.id);
    const name = text(record?.localized_name);
    if (id === null || !name) continue;
    names.set(id, name);
  }
  if (names.size === 0) throw permanent("OpenDota hero list had no heroes");
  return names;
}

function requireList(payload: unknown, what: string): unknown[] {
  if (Array.isArray(payload)) return payload;
  const error = text(asRecord(payload)?.error);
  throw permanent(
    error
      ? `OpenDota ${what} failed: ${error}`
      : `OpenDota ${what} was not a list`,
  );
}

function usableRows<T>(rows: unknown[], parsed: T[], what: string): T[] {
  if (rows.length > 0 && parsed.length === 0) {
    throw permanent(`OpenDota ${what} had no usable rows`);
  }
  return parsed;
}

function parsePlayerGame(
  row: unknown,
  heroes: Map<number, string>,
  accountId: string,
  fetchedAt: string,
): PlayerGame | null {
  const record = asRecord(row);
  const matchId = positiveInt(record?.match_id);
  const playerSlot = whole(record?.player_slot);
  if (matchId === null || playerSlot === null || playerSlot < 0) return null;
  const heroId = positiveInt(record?.hero_id);
  const kills = whole(record?.kills);
  const deaths = whole(record?.deaths);
  const assists = whole(record?.assists);
  const mode = whole(record?.game_mode);
  const lobby = whole(record?.lobby_type);
  const lane = positiveInt(record?.lane_role);
  const averageRank = positiveInt(record?.average_rank);
  return {
    accountId,
    matchId: String(matchId),
    heroId,
    heroName: heroId === null ? null : heroes.get(heroId) ?? null,
    team: teamOf(playerSlot),
    playerSlot,
    won: wonOf(playerSlot, flag(record?.radiant_win)),
    kills,
    deaths,
    assists,
    kda: kdaOf(kills, deaths, assists),
    durationSeconds: whole(record?.duration),
    startedAt: unixToIso(record?.start_time),
    gameMode: mode,
    gameModeName: named(GAME_MODES, mode, "Mode"),
    lobbyType: lobby,
    lobbyName: named(LOBBY_TYPES, lobby, "Lobby"),
    goldPerMin: whole(record?.gold_per_min),
    xpPerMin: whole(record?.xp_per_min),
    lastHits: whole(record?.last_hits),
    denies: whole(record?.denies),
    heroDamage: whole(record?.hero_damage),
    towerDamage: whole(record?.tower_damage),
    heroHealing: whole(record?.hero_healing),
    laneRole: lane,
    laneRoleName: named(LANE_ROLES, lane, "Lane"),
    partySize: whole(record?.party_size),
    leaverStatus: whole(record?.leaver_status),
    averageRank,
    averageRankName: rankName(averageRank),
    fetchedAt,
  };
}

function parsePlayerHero(
  row: unknown,
  heroes: Map<number, string>,
  accountId: string,
  fetchedAt: string,
): PlayerHero | null {
  const record = asRecord(row);
  const heroId = positiveInt(record?.hero_id);
  const games = whole(record?.games);
  const wins = whole(record?.win);
  if (heroId === null || games === null || wins === null) return null;
  return {
    accountId,
    heroId,
    heroName: heroes.get(heroId) ?? null,
    games,
    wins,
    winPercent: percentOf(wins, games),
    lastPlayedAt: unixToIso(record?.last_played),
    withGames: whole(record?.with_games),
    withWins: whole(record?.with_win),
    againstGames: whole(record?.against_games),
    againstWins: whole(record?.against_win),
    fetchedAt,
  };
}

function parsePeer(
  row: unknown,
  accountId: string,
  fetchedAt: string,
): Peer | null {
  const record = asRecord(row);
  const peerAccountId = accountFromValue(record?.account_id);
  const games = whole(record?.games);
  const wins = whole(record?.win);
  if (!peerAccountId || games === null || wins === null) return null;
  const withGames = whole(record?.with_games);
  return {
    accountId,
    peerAccountId,
    steamId: steam64FromAccount(peerAccountId),
    personaName: text(record?.personaname),
    proName: text(record?.name),
    avatarUrl: text(record?.avatarfull),
    games,
    wins,
    winPercent: percentOf(wins, games),
    withGames,
    withWins: whole(record?.with_win),
    againstGames: whole(record?.against_games),
    againstWins: whole(record?.against_win),
    withGoldPerMin: averageOf(finite(record?.with_gpm_sum), withGames),
    withXpPerMin: averageOf(finite(record?.with_xpm_sum), withGames),
    lastPlayedAt: unixToIso(record?.last_played),
    fetchedAt,
  };
}

function parseMatchLine(
  row: unknown,
  heroes: Map<number, string>,
  matchId: string,
  radiantWin: boolean | null,
  fetchedAt: string,
): MatchLine | null {
  const record = asRecord(row);
  const playerSlot = whole(record?.player_slot);
  if (playerSlot === null || playerSlot < 0) return null;
  const accountId = accountFromValue(record?.account_id);
  const heroId = positiveInt(record?.hero_id);
  const kills = whole(record?.kills);
  const deaths = whole(record?.deaths);
  const assists = whole(record?.assists);
  const lane = positiveInt(record?.lane_role);
  return {
    matchId,
    accountId,
    steamId: accountId ? steam64FromAccount(accountId) : null,
    personaName: text(record?.personaname),
    proName: text(record?.name),
    heroId,
    heroName: heroId === null ? null : heroes.get(heroId) ?? null,
    team: teamOf(playerSlot),
    playerSlot,
    won: wonOf(playerSlot, radiantWin),
    kills,
    deaths,
    assists,
    kda: kdaOf(kills, deaths, assists),
    goldPerMin: whole(record?.gold_per_min),
    xpPerMin: whole(record?.xp_per_min),
    lastHits: whole(record?.last_hits),
    denies: whole(record?.denies),
    heroDamage: whole(record?.hero_damage),
    towerDamage: whole(record?.tower_damage),
    heroHealing: whole(record?.hero_healing),
    level: whole(record?.level),
    netWorth: whole(record?.net_worth),
    laneRole: lane,
    laneRoleName: named(LANE_ROLES, lane, "Lane"),
    leaverStatus: whole(record?.leaver_status),
    fetchedAt,
  };
}

async function pause(ctx: ExecContext, pace: Pace): Promise<void> {
  const spacing = clampInt(ctx.globalArgs.requestSpacingMs, 1000, 0, 5000);
  if (pace.calls > 0 && spacing > 0) {
    if (ctx.signal?.aborted) throw ctx.signal.reason ?? permanent("aborted");
    await new Promise((resolve) => setTimeout(resolve, spacing));
  }
  pace.calls += 1;
}

function openUrl(
  ctx: ExecContext,
  path: string,
  query: Record<string, string>,
): URL {
  const base = (ctx.globalArgs.baseUrl || DEFAULT_OPEN_DOTA).replace(
    /\/+$/,
    "",
  );
  let url: URL;
  try {
    url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  } catch {
    throw permanent(`OpenDota base URL is invalid: ${base}`);
  }
  const key = ctx.globalArgs.apiKey?.trim();
  if (key) url.searchParams.set("api_key", key);
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.set(name, value);
  }
  return url;
}

function steamUrl(
  ctx: ExecContext,
  iface: string,
  query: Record<string, string>,
): URL {
  const base = (ctx.globalArgs.steamBaseUrl || DEFAULT_STEAM).replace(
    /\/+$/,
    "",
  );
  let url: URL;
  try {
    url = new URL(`${base}/${iface}`);
  } catch {
    throw permanent(`Steam base URL is invalid: ${base}`);
  }
  url.searchParams.set("format", "json");
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.set(name, value);
  }
  return url;
}

async function httpGet(
  ctx: ExecContext,
  pace: Pace,
  service: string,
  url: URL,
  what: string,
): Promise<unknown> {
  await pause(ctx, pace);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        "Accept": "application/json",
        "User-Agent": ctx.globalArgs.userAgent || DEFAULT_USER_AGENT,
      },
      signal: ctx.signal,
    });
  } catch (error) {
    if (ctx.signal?.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${service} ${what} request failed (transient): ${redact(message, ctx)}`,
    );
  }
  const body = await response.text();
  const safe = redact(summarize(body), ctx);
  if (response.status === 404) throw permanent(`${service} has no ${what}`);
  if (!response.ok) {
    const kind = isTransient(response.status) ? "transient" : "permanent";
    throw new Error(
      `${service} ${what} failed (${kind}): HTTP ${response.status} — ${safe}`,
    );
  }
  try {
    return JSON.parse(body);
  } catch {
    throw permanent(
      `${service} ${what} returned non-JSON: HTTP ${response.status} — ${safe}`,
    );
  }
}

async function openGet(
  ctx: ExecContext,
  pace: Pace,
  what: string,
  path: string,
  query: Record<string, string>,
): Promise<unknown> {
  return await httpGet(ctx, pace, "OpenDota", openUrl(ctx, path, query), what);
}

async function steamGet(
  ctx: ExecContext,
  pace: Pace,
  what: string,
  iface: string,
  query: Record<string, string>,
): Promise<unknown> {
  return await httpGet(ctx, pace, "Steam", steamUrl(ctx, iface, query), what);
}

async function resolveAccount(
  ctx: ExecContext,
  pace: Pace,
  player: string,
): Promise<string> {
  const identified = identifyPlayer(player);
  if ("accountId" in identified) return identified.accountId;
  const key = ctx.globalArgs.steamApiKey?.trim();
  if (!key) {
    throw permanent(
      "A Steam vanity name needs steamApiKey. Pass a Steam32 account id, " +
        "a SteamID64, or an opendota.com, dotabuff.com, stratz.com, or " +
        "steamcommunity.com/profiles URL",
    );
  }
  const payload = await steamGet(ctx, pace, "ResolveVanityURL", RESOLVE, {
    key,
    vanityurl: identified.vanity,
    url_type: "1",
  });
  const response = asRecord(asRecord(payload)?.response);
  const steamId = text(response?.steamid);
  if (response?.success === 1 && steamId) return accountFromSteam64(steamId);
  throw permanent(
    `Steam has no profile for vanity "${identified.vanity.slice(0, 64)}"`,
  );
}

async function loadHeroNames(
  ctx: ExecContext,
  pace: Pace,
): Promise<Map<number, string>> {
  try {
    const payload = await openGet(ctx, pace, "hero list", "/heroes", {});
    return parseHeroNames(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("(transient)") || ctx.signal?.aborted) throw error;
    ctx.logger?.warning?.("Dota hero names unavailable: {error}", {
      error: message,
    });
    return new Map();
  }
}

async function save(
  ctx: ExecContext,
  spec: string,
  name: string,
  schema: z.ZodType,
  data: unknown,
): Promise<DataHandle> {
  let parsed: unknown;
  try {
    parsed = schema.parse(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw permanent(
      `Dota record ${spec}/${name} did not match its schema: ${message}`,
    );
  }
  return await ctx.writeResource(spec, name, parsed as Record<string, unknown>);
}

async function runPopulation(
  _args: Record<string, never>,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  ctx.logger?.info("Fetching Dota 2 current player count");
  const payload = await steamGet(
    ctx,
    { calls: 0 },
    "GetNumberOfCurrentPlayers",
    POPULATION,
    { appid: String(DOTA_APP_ID) },
  );
  const record = {
    appId: DOTA_APP_ID,
    playerCount: parsePopulation(payload),
    fetchedAt: new Date().toISOString(),
  };
  ctx.logger?.info("Recorded Dota 2 player count {count}", {
    count: record.playerCount,
  });
  return {
    dataHandles: [
      await save(
        ctx,
        "population",
        "population-current",
        PopulationSchema,
        record,
      ),
    ],
  };
}

async function runSearch(
  args: { query: string; limit?: number },
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const query = args.query.trim();
  if (!query) throw permanent("Search query is empty");
  const limit = args.limit ?? 10;
  ctx.logger?.info("Searching OpenDota for {query}", { query });
  const payload = await openGet(ctx, { calls: 0 }, "search", "/search", {
    q: query,
  });
  const rows = requireList(payload, "search");
  const fetchedAt = new Date().toISOString();
  const hits = [];
  for (const row of rows) {
    const record = asRecord(row);
    const accountId = accountFromValue(record?.account_id);
    if (!accountId) continue;
    hits.push({
      query,
      accountId,
      steamId: steam64FromAccount(accountId),
      personaName: text(record?.personaname),
      avatarUrl: text(record?.avatarfull),
      similarity: rounded(record?.similarity ?? record?.sml),
      lastMatchAt: isoOrNull(record?.last_match_time),
      fetchedAt,
    });
  }
  const stored = hits.slice(0, limit);
  const token = instanceToken(query);
  const handles: DataHandle[] = [
    await save(ctx, "searchSummary", `search-${token}`, SearchSummarySchema, {
      query,
      count: stored.length,
      available: hits.length,
      truncated: hits.length > stored.length,
      fetchedAt,
    }),
  ];
  for (const hit of stored) {
    handles.push(
      await save(
        ctx,
        "searchHit",
        `search-${token}-${hit.accountId}`,
        SearchHitSchema,
        hit,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} OpenDota search hits", {
    count: stored.length,
  });
  return { dataHandles: handles };
}

async function runStats(
  args: { player: string } & WindowInput,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const pace: Pace = { calls: 0 };
  const accountId = await resolveAccount(ctx, pace, args.player);
  const window = statsWindow(args);
  const query = windowQuery(window);
  ctx.logger?.info("Fetching Dota 2 stats for {accountId}", { accountId });
  const profile = parseProfile(
    await openGet(
      ctx,
      pace,
      `player ${accountId}`,
      `/players/${accountId}`,
      {},
    ),
    accountId,
  );
  const winLoss = parseWinLoss(
    await openGet(
      ctx,
      pace,
      `win/loss ${accountId}`,
      `/players/${accountId}/wl`,
      query,
    ),
  );
  const totals = parseTotals(
    await openGet(
      ctx,
      pace,
      `totals ${accountId}`,
      `/players/${accountId}/totals`,
      query,
    ),
  );
  const games = winLoss.wins + winLoss.losses;
  const fetchedAt = new Date().toISOString();
  const suffix = windowSuffix(window, undefined, false);
  const record = {
    ...profile,
    opendotaUrl: opendotaUrl(profile.accountId),
    wins: winLoss.wins,
    losses: winLoss.losses,
    games,
    winPercent: percentOf(winLoss.wins, games),
    averageKills: totalAverage(totals, "kills"),
    averageDeaths: totalAverage(totals, "deaths"),
    averageAssists: totalAverage(totals, "assists"),
    kda: totalAverage(totals, "kda"),
    goldPerMin: totalAverage(totals, "gold_per_min"),
    xpPerMin: totalAverage(totals, "xp_per_min"),
    lastHits: totalAverage(totals, "last_hits"),
    denies: totalAverage(totals, "denies"),
    heroDamage: totalAverage(totals, "hero_damage"),
    towerDamage: totalAverage(totals, "tower_damage"),
    heroHealing: totalAverage(totals, "hero_healing"),
    averageDurationSeconds: totalAverage(totals, "duration"),
    ...windowFields(window),
    significant: window.significant ?? true,
    totals,
    fetchedAt,
  };
  ctx.logger?.info("Recorded Dota 2 stats for {accountId}", {
    accountId: profile.accountId,
  });
  return {
    dataHandles: [
      await save(
        ctx,
        "playerStats",
        `stats-${profile.accountId}${suffix}`,
        PlayerStatsSchema,
        record,
      ),
    ],
  };
}

async function runMatches(
  args: { player: string } & WindowInput,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const pace: Pace = { calls: 0 };
  const accountId = await resolveAccount(ctx, pace, args.player);
  const window = matchesWindow(args);
  ctx.logger?.info("Fetching Dota 2 matches for {accountId}", { accountId });
  const path = window.recent
    ? `/players/${accountId}/recentMatches`
    : `/players/${accountId}/matches`;
  const query = window.recent ? {} : windowQuery(window);
  const payload = await openGet(ctx, pace, `matches ${accountId}`, path, query);
  const heroes = await loadHeroNames(ctx, pace);
  const rows = requireList(payload, "matches");
  const fetchedAt = new Date().toISOString();
  const parsedGames = usableRows(
    rows,
    rows.flatMap((row) => {
      const game = parsePlayerGame(row, heroes, accountId, fetchedAt);
      return game ? [game] : [];
    }),
    "matches",
  );
  const games = parsedGames.slice(0, window.limit ?? parsedGames.length);
  const suffix = windowSuffix(window, 20, true);
  const fields = windowFields(window);
  const handles: DataHandle[] = [
    await save(
      ctx,
      "matchSummary",
      `matches-${accountId}${suffix}`,
      MatchSummarySchema,
      {
        accountId,
        steamId: steam64FromAccount(accountId),
        source: window.recent ? "recent" : "history",
        count: games.length,
        truncated: parsedGames.length > games.length,
        ...fields,
        fetchedAt,
      },
    ),
  ];
  for (const game of games) {
    handles.push(
      await save(
        ctx,
        "playerGame",
        `game-${accountId}${suffix}-${game.matchId}`,
        PlayerGameSchema,
        game,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} Dota 2 matches for {accountId}", {
    count: games.length,
    accountId,
  });
  return { dataHandles: handles };
}

async function runHeroes(
  args: { player: string } & WindowInput,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const pace: Pace = { calls: 0 };
  const accountId = await resolveAccount(ctx, pace, args.player);
  const window = statsWindow(args);
  ctx.logger?.info("Fetching Dota 2 heroes for {accountId}", { accountId });
  const payload = await openGet(
    ctx,
    pace,
    `heroes ${accountId}`,
    `/players/${accountId}/heroes`,
    windowQuery(window),
  );
  const heroes = await loadHeroNames(ctx, pace);
  const rows = requireList(payload, "heroes");
  const fetchedAt = new Date().toISOString();
  const parsed = usableRows(
    rows,
    rows.flatMap((row) => {
      const hero = parsePlayerHero(row, heroes, accountId, fetchedAt);
      return hero ? [hero] : [];
    }),
    "heroes",
  );
  parsed.sort((a, b) => b.games - a.games || a.heroId - b.heroId);
  const stored = parsed;
  const suffix = windowSuffix(window, undefined, false);
  const handles: DataHandle[] = [
    await save(
      ctx,
      "heroSummary",
      `heroes-${accountId}${suffix}`,
      HeroSummarySchema,
      {
        accountId,
        steamId: steam64FromAccount(accountId),
        count: stored.length,
        ...windowFields(window),
        significant: window.significant ?? true,
        fetchedAt,
      },
    ),
  ];
  for (const hero of stored) {
    handles.push(
      await save(
        ctx,
        "playerHero",
        `hero-${accountId}${suffix}-${hero.heroId}`,
        PlayerHeroSchema,
        hero,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} Dota 2 heroes for {accountId}", {
    count: stored.length,
    accountId,
  });
  return { dataHandles: handles };
}

async function runPeers(
  args: { player: string } & WindowInput,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const pace: Pace = { calls: 0 };
  const accountId = await resolveAccount(ctx, pace, args.player);
  const window = fillWindow(args, args.limit);
  window.significant = args.significant ?? true;
  ctx.logger?.info("Fetching Dota 2 peers for {accountId}", { accountId });
  const payload = await openGet(
    ctx,
    pace,
    `peers ${accountId}`,
    `/players/${accountId}/peers`,
    windowQuery(window),
  );
  const rows = requireList(payload, "peers");
  const fetchedAt = new Date().toISOString();
  const parsed = usableRows(
    rows,
    rows.flatMap((row) => {
      const peer = parsePeer(row, accountId, fetchedAt);
      return peer ? [peer] : [];
    }),
    "peers",
  );
  parsed.sort((a, b) =>
    b.games - a.games || a.peerAccountId.localeCompare(b.peerAccountId)
  );
  const stored = parsed.slice(0, 50);
  const suffix = windowSuffix(window, undefined, false);
  const handles: DataHandle[] = [
    await save(
      ctx,
      "peerSummary",
      `peers-${accountId}${suffix}`,
      PeerSummarySchema,
      {
        accountId,
        steamId: steam64FromAccount(accountId),
        count: stored.length,
        truncated: parsed.length > stored.length,
        ...windowFields(window),
        significant: window.significant ?? true,
        fetchedAt,
      },
    ),
  ];
  for (const peer of stored) {
    handles.push(
      await save(
        ctx,
        "peer",
        `peer-${accountId}${suffix}-${peer.peerAccountId}`,
        PeerSchema,
        peer,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} Dota 2 peers for {accountId}", {
    count: stored.length,
    accountId,
  });
  return { dataHandles: handles };
}

async function runMatch(
  args: { matchId: number },
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const matchId = String(args.matchId);
  const pace: Pace = { calls: 0 };
  ctx.logger?.info("Fetching Dota 2 match {matchId}", { matchId });
  const payload = await openGet(
    ctx,
    pace,
    `match ${matchId}`,
    `/matches/${matchId}`,
    {},
  );
  const root = asRecord(payload);
  if (!root) throw permanent("OpenDota match response was not an object");
  const error = text(root.error);
  if (error) throw permanent(`OpenDota match lookup failed: ${error}`);
  const id = positiveInt(root.match_id);
  if (id === null) throw permanent("OpenDota match response has no match_id");
  const heroes = await loadHeroNames(ctx, pace);
  const players = root.players;
  if (!Array.isArray(players)) {
    throw permanent("OpenDota match response has no players");
  }
  const fetchedAt = new Date().toISOString();
  const radiantWin = flag(root.radiant_win);
  const mode = whole(root.game_mode);
  const lobby = whole(root.lobby_type);
  const lines = players.flatMap((row) => {
    const line = parseMatchLine(row, heroes, String(id), radiantWin, fetchedAt);
    return line ? [line] : [];
  });
  if (players.length > 0 && lines.length === 0) {
    throw permanent("OpenDota match had no usable players");
  }
  lines.sort((a, b) => a.playerSlot - b.playerSlot);
  const stored = lines.slice(0, 24);
  const record = {
    matchId: String(id),
    durationSeconds: whole(root.duration),
    startedAt: unixToIso(root.start_time),
    radiantWin,
    radiantScore: whole(root.radiant_score),
    direScore: whole(root.dire_score),
    gameMode: mode,
    gameModeName: named(GAME_MODES, mode, "Mode"),
    lobbyType: lobby,
    lobbyName: named(LOBBY_TYPES, lobby, "Lobby"),
    firstBloodSeconds: whole(root.first_blood_time),
    cluster: whole(root.cluster),
    region: whole(root.region),
    patch: whole(root.patch),
    playerCount: stored.length,
    truncated: lines.length > stored.length,
    opendotaUrl: `https://www.opendota.com/matches/${id}`,
    fetchedAt,
  };
  const handles: DataHandle[] = [
    await save(ctx, "match", `match-${id}`, MatchSchema, record),
  ];
  for (const line of stored) {
    handles.push(
      await save(
        ctx,
        "matchLine",
        `line-${id}-${line.playerSlot}`,
        MatchLineSchema,
        line,
      ),
    );
  }
  ctx.logger?.info("Recorded Dota 2 match {matchId} with {count} players", {
    matchId: id,
    count: stored.length,
  });
  return { dataHandles: handles };
}

/** Dota 2 player stats from OpenDota, and the live population from Steam. */
export const model = {
  type: "@jamesakeech/dota-2",
  version: "2026.12.10.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    population: {
      description: "Players currently in Dota 2",
      schema: PopulationSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    searchSummary: {
      description: "How many OpenDota name matches were stored",
      schema: SearchSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    searchHit: {
      description: "One player returned by an OpenDota name search",
      schema: SearchHitSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    playerStats: {
      description: "One player's rank, MMR, win/loss, and per-game averages",
      schema: PlayerStatsSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    matchSummary: {
      description: "How many of a player's matches were stored",
      schema: MatchSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    playerGame: {
      description: "One match on a player's record",
      schema: PlayerGameSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    heroSummary: {
      description: "How many heroes were stored for a player",
      schema: HeroSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    playerHero: {
      description: "One hero's games and wins for a player",
      schema: PlayerHeroSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    peerSummary: {
      description: "How many teammates were stored for a player",
      schema: PeerSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    peer: {
      description: "One account this player has queued with",
      schema: PeerSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    match: {
      description: "Score and duration for one Dota 2 match",
      schema: MatchSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    matchLine: {
      description: "One player's line on a Dota 2 match scoreboard",
      schema: MatchLineSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
  },
  methods: {
    population: {
      description: "Record how many people are in Dota 2 right now. Uses " +
        "ISteamUserStats/GetNumberOfCurrentPlayers for app 570. No API key. " +
        "Writes population-current.",
      kind: "read" as const,
      arguments: z.object({}),
      execute: runPopulation,
    },
    search: {
      description:
        "Find players by persona name. Uses OpenDota /search. Writes " +
        "search-<query> and one search-<query>-<accountId> per hit. Pass " +
        "the account id to stats, matches, heroes, or peers.",
      kind: "read" as const,
      arguments: SearchArgs,
      execute: runSearch,
    },
    stats: {
      description:
        "Record one player's rank, medal, MMR, win/loss, and per-game " +
        "averages from OpenDota /players, /wl, and /totals. player is an " +
        "account id, SteamID64, or profile URL. Writes stats-<accountId>. " +
        "A filter adds a short suffix so a different window keeps its own record.",
      kind: "read" as const,
      arguments: StatsArgs,
      execute: runStats,
    },
    matches: {
      description:
        "Record one player's matches. The default 20 rows come from " +
        "/recentMatches and include gold, experience, and damage. A longer " +
        "list or any filter uses /matches. Writes matches-<accountId> and " +
        "one game-<accountId>-<matchId> per match. Filtered reads add a " +
        "history suffix.",
      kind: "read" as const,
      arguments: MatchesArgs,
      execute: runMatches,
    },
    heroes: {
      description:
        "Record one player's hero pool from OpenDota /heroes, most played " +
        "first, with display names from the hero catalog. limit is a match " +
        "window, and every hero in that window is stored. Writes " +
        "heroes-<accountId> and one hero-<accountId>-<heroId> per hero.",
      kind: "read" as const,
      arguments: HeroesArgs,
      execute: runHeroes,
    },
    peers: {
      description:
        "Record accounts this player has queued with, from OpenDota /peers. " +
        "Stores the 50 teammates with the most games together. limit is a " +
        "match window. Writes peers-<accountId> and one " +
        "peer-<accountId>-<peerId> per teammate.",
      kind: "read" as const,
      arguments: PeersArgs,
      execute: runPeers,
    },
    match: {
      description:
        "Record one match scoreboard from OpenDota /matches/{matchId}. " +
        "Writes match-<matchId> and one line-<matchId>-<slot> per player, " +
        "including an anonymous account when OpenDota has no Steam id.",
      kind: "read" as const,
      arguments: MatchArgs,
      execute: runMatch,
    },
  },
};
