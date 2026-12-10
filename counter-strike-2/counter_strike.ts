/**
 * Counter-Strike 2 stats from the Steam Web API (app 730).
 *
 * Reads current players, global achievement rates, operation map playtime,
 * matchmaking and datacenter status, and one public profile's lifetime stats
 * and achievements. Requests are GET-only.
 *
 * @module
 */
import { z } from "npm:zod@4";

const CS2_APP_ID = 730;
const DEFAULT_BASE_URL = "https://api.steampowered.com";
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; swamp-counter-strike-2/1.0; +https://github.com/jimmykeech/swamp-extensions)";

const POPULATION = "ISteamUserStats/GetNumberOfCurrentPlayers/v1";
const GLOBALS = "ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2";
const MAPS = "ICSGOServers_730/GetGameMapsPlaytime/v1";
const SERVERS = "ICSGOServers_730/GetGameServersStatus/v1";
const RESOLVE = "ISteamUser/ResolveVanityURL/v1";
const SUMMARIES = "ISteamUser/GetPlayerSummaries/v2";
const USER_STATS = "ISteamUserStats/GetUserStatsForGame/v2";
const PLAYER_ACHIEVEMENTS = "ISteamUserStats/GetPlayerAchievements/v1";
const SCHEMA = "ISteamUserStats/GetSchemaForGame/v2";

/**
 * Suffixes of `total_kills_*` / `total_shots_*` / `total_hits_*` that are
 * aggregate counters, not a weapon id.
 */
const NOT_WEAPONS = new Set([
  "headshot",
  "enemy_weapon",
  "enemy_blinded",
  "against_zoomed_sniper",
  "knife_fight",
  "fired",
  "hit",
]);

const PERSONA_STATE = [
  "offline",
  "online",
  "busy",
  "away",
  "snooze",
  "looking to trade",
  "looking to play",
];

/** Global arguments for every Counter-Strike 2 method. */
const GlobalArgsSchema = z.object({
  apiKey: z.string().min(1).meta({ sensitive: true }).optional().describe(
    "Steam Web API key from https://steamcommunity.com/dev/apikey. Required " +
      "for maps, servers, stats, and achievements. Supply it with " +
      "${{ vault.get('<vault>', '<key>') }}. population and globals omit it.",
  ),
  baseUrl: z.string().min(1).default(DEFAULT_BASE_URL).describe(
    "Steam Web API origin, without a trailing slash",
  ),
  userAgent: z.string().min(1).default(DEFAULT_USER_AGENT).describe(
    "User-Agent sent on each Steam request",
  ),
  requestSpacingMs: z.number().int().min(0).max(5000).default(100).describe(
    "Milliseconds to wait before each Steam call after the first in a run",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const PopulationSchema = z.object({
  appId: z.number().int(),
  playerCount: z.number().int(),
  fetchedAt: z.iso.datetime(),
});

const GlobalSummarySchema = z.object({
  appId: z.number().int(),
  count: z.number().int(),
  fetchedAt: z.iso.datetime(),
});

const GlobalAchievementSchema = z.object({
  appId: z.number().int(),
  name: z.string(),
  percent: z.number(),
  fetchedAt: z.iso.datetime(),
});

const MapSummarySchema = z.object({
  appId: z.number().int(),
  interval: z.string(),
  gamemode: z.string(),
  mapgroup: z.string(),
  mapCount: z.number().int(),
  intervalStart: z.iso.datetime().nullable(),
  fetchedAt: z.iso.datetime(),
});

const MapPlaySchema = z.object({
  appId: z.number().int(),
  interval: z.string(),
  gamemode: z.string(),
  mapgroup: z.string(),
  map: z.string(),
  percent: z.number(),
  intervalStart: z.iso.datetime().nullable(),
  fetchedAt: z.iso.datetime(),
});

const MatchmakingSchema = z.object({
  appId: z.number().int(),
  appVersion: z.number().int().nullable(),
  reportedAt: z.iso.datetime().nullable(),
  scheduler: z.string().nullable(),
  onlineServers: z.number().int().nullable(),
  onlinePlayers: z.number().int().nullable(),
  searchingPlayers: z.number().int().nullable(),
  searchSecondsAvg: z.number().nullable(),
  fetchedAt: z.iso.datetime(),
});

const ServiceSchema = z.object({
  name: z.string(),
  status: z.string(),
  latency: z.string().nullable(),
  fetchedAt: z.iso.datetime(),
});

const DatacenterSchema = z.object({
  name: z.string(),
  capacity: z.string(),
  load: z.string(),
  fetchedAt: z.iso.datetime(),
});

const WeaponSchema = z.object({
  weapon: z.string(),
  kills: z.number().int(),
  shots: z.number().int().nullable(),
  hits: z.number().int().nullable(),
  accuracyPercent: z.number().nullable(),
});

const PlayerMapSchema = z.object({
  map: z.string(),
  wins: z.number().int().nullable(),
  rounds: z.number().int().nullable(),
  winPercent: z.number().nullable(),
});

const LastMatchSchema = z.object({
  kills: z.number().int().nullable(),
  deaths: z.number().int().nullable(),
  damage: z.number().int().nullable(),
  rounds: z.number().int().nullable(),
  wins: z.number().int().nullable(),
  ctWins: z.number().int().nullable(),
  tWins: z.number().int().nullable(),
  moneySpent: z.number().int().nullable(),
  favoriteWeaponId: z.number().int().nullable(),
  favoriteWeaponKills: z.number().int().nullable(),
});

const StatEntrySchema = z.object({
  name: z.string(),
  value: z.number(),
});

const PlayerStatsSchema = z.object({
  appId: z.number().int(),
  steamId: z.string(),
  personaName: z.string().nullable(),
  profileUrl: z.string().nullable(),
  visibility: z.string(),
  personaState: z.string(),
  playingCs2: z.boolean(),
  gameName: z.string(),
  kills: z.number().int().nullable(),
  deaths: z.number().int().nullable(),
  killDeathRatio: z.number().nullable(),
  headshotKills: z.number().int().nullable(),
  headshotPercent: z.number().nullable(),
  shotsFired: z.number().int().nullable(),
  shotsHit: z.number().int().nullable(),
  accuracyPercent: z.number().nullable(),
  roundWins: z.number().int().nullable(),
  roundsPlayed: z.number().int().nullable(),
  matchesPlayed: z.number().int().nullable(),
  matchesWon: z.number().int().nullable(),
  matchWinPercent: z.number().nullable(),
  mvps: z.number().int().nullable(),
  damageDone: z.number().int().nullable(),
  timePlayedSeconds: z.number().int().nullable(),
  bombsPlanted: z.number().int().nullable(),
  bombsDefused: z.number().int().nullable(),
  moneyEarned: z.number().int().nullable(),
  weapons: z.array(WeaponSchema),
  maps: z.array(PlayerMapSchema),
  lastMatch: LastMatchSchema.nullable(),
  stats: z.array(StatEntrySchema),
  fetchedAt: z.iso.datetime(),
});

const AchievementSummarySchema = z.object({
  appId: z.number().int(),
  steamId: z.string(),
  personaName: z.string().nullable(),
  total: z.number().int(),
  unlocked: z.number().int(),
  percent: z.number().nullable(),
  fetchedAt: z.iso.datetime(),
});

const AchievementSchema = z.object({
  appId: z.number().int(),
  steamId: z.string(),
  apiName: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  achieved: z.boolean(),
  unlockedAt: z.iso.datetime().nullable(),
  hidden: z.boolean().nullable(),
  iconUrl: z.string().nullable(),
  fetchedAt: z.iso.datetime(),
});

type Population = z.infer<typeof PopulationSchema>;
type GlobalSummary = z.infer<typeof GlobalSummarySchema>;
type GlobalAchievement = z.infer<typeof GlobalAchievementSchema>;
type MapSummary = z.infer<typeof MapSummarySchema>;
type MapPlay = z.infer<typeof MapPlaySchema>;
type Matchmaking = z.infer<typeof MatchmakingSchema>;
type ServiceStatus = z.infer<typeof ServiceSchema>;
type Datacenter = z.infer<typeof DatacenterSchema>;
type Weapon = z.infer<typeof WeaponSchema>;
type PlayerMap = z.infer<typeof PlayerMapSchema>;
type LastMatch = z.infer<typeof LastMatchSchema>;
type StatEntry = z.infer<typeof StatEntrySchema>;
type PlayerStats = z.infer<typeof PlayerStatsSchema>;
type AchievementSummary = z.infer<typeof AchievementSummarySchema>;
type Achievement = z.infer<typeof AchievementSchema>;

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

type Profile = {
  steamId: string;
  personaName: string | null;
  profileUrl: string | null;
  visibility: string;
  personaState: string;
  playingCs2: boolean;
};

type Pace = { calls: number };

type MapQuery = { interval: string; gamemode: string; mapgroup: string };

type ParsedMaps = {
  intervalStart: string | null;
  maps: { map: string; percent: number }[];
};

type ParsedServers = {
  matchmaking: Omit<Matchmaking, "fetchedAt">;
  services: Omit<ServiceStatus, "fetchedAt">[];
  datacenters: Omit<Datacenter, "fetchedAt">[];
};

type SchemaAchievement = {
  displayName: string;
  description: string | null;
  hidden: boolean;
  iconUrl: string | null;
};

type RawAchievement = {
  apiName: string;
  achieved: boolean;
  unlocktime: number;
};

const PlayerArgs = z.object({
  player: z.string().min(1).describe(
    "SteamID64, a profile vanity name, or a steamcommunity.com profile URL",
  ),
});

const MapArgs = z.object({
  interval: z.enum(["day", "week", "month"]).default("week").describe(
    "Aggregation window ending at the previous midnight GMT",
  ),
  gamemode: z.enum(["competitive", "casual"]).default("competitive").describe(
    "Game mode the playtime share is counted for",
  ),
  mapgroup: z.string().min(1).default("operation").describe(
    "Map group. Valve documents operation as the accepted value",
  ),
});

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asData(data: object): Record<string, unknown> {
  return data as unknown as Record<string, unknown>;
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

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function percentOf(
  numerator: number | null,
  denominator: number | null,
): number | null {
  if (numerator === null || denominator === null || denominator === 0) {
    return null;
  }
  return round2((numerator / denominator) * 100);
}

function ratio(
  numerator: number | null,
  denominator: number | null,
): number | null {
  if (numerator === null || denominator === null || denominator === 0) {
    return null;
  }
  return round2(numerator / denominator);
}

/** Steam returns unix seconds. Zero and missing values mean "not set". */
function unixToIso(value: unknown): string | null {
  const n = finite(value);
  if (n === null || n <= 0) return null;
  const ms = n > 10_000_000_000 ? n : n * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function summarize(body: string): string {
  const trimmed = body.trim().replace(/\s+/g, " ");
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}

function redact(body: string, key: string | undefined): string {
  let out = body;
  if (key && key.length > 0) out = out.split(key).join("[redacted]");
  return out.replace(/([?&]key=)[^&\s"']+/gi, "$1[redacted]");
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

function requireKey(ctx: ExecContext): string {
  const key = ctx.globalArgs.apiKey?.trim();
  if (!key) {
    throw permanent(
      "Steam Web API key is missing. Set apiKey from a vault with " +
        "${{ vault.get('<vault>', '<key>') }}",
    );
  }
  return key;
}

/**
 * Turn a SteamID64, vanity, or steamcommunity profile URL into a lookup.
 * Throws when the text is neither a 17-digit id nor a vanity token.
 */
function identifyPlayer(
  input: string,
): { steamId: string } | { vanity: string } {
  const trimmed = input.trim();
  const profile = trimmed.match(
    /steamcommunity\.com\/profiles\/(\d{17})(?:\/|$|\?|#)/i,
  );
  if (profile) return { steamId: profile[1] };
  const vanityUrl = trimmed.match(
    /steamcommunity\.com\/id\/([^/?#]+)/i,
  );
  if (vanityUrl) {
    let vanity = vanityUrl[1];
    try {
      vanity = decodeURIComponent(vanity);
    } catch {
      // Keep the raw path segment when it is not valid percent-encoding.
    }
    return { vanity };
  }
  if (/^\d{17}$/.test(trimmed)) return { steamId: trimmed };
  if (/^[A-Za-z0-9_-]{2,64}$/.test(trimmed)) return { vanity: trimmed };
  throw permanent(
    `Cannot read a SteamID64 or vanity name from "${trimmed.slice(0, 80)}"`,
  );
}

function statMap(entries: StatEntry[]): Map<string, number> {
  const stats = new Map<string, number>();
  for (const entry of entries) stats.set(entry.name, entry.value);
  return stats;
}

function statInt(stats: Map<string, number>, name: string): number | null {
  const value = stats.get(name);
  return value === undefined ? null : Math.trunc(value);
}

function weaponsFrom(stats: Map<string, number>): Weapon[] {
  const ids = new Set<string>();
  for (const name of stats.keys()) {
    const match = name.match(/^total_(?:kills|shots|hits)_(.+)$/);
    if (!match || NOT_WEAPONS.has(match[1])) continue;
    ids.add(match[1]);
  }
  const weapons: Weapon[] = [];
  for (const weapon of ids) {
    const kills = statInt(stats, `total_kills_${weapon}`);
    if (kills === null) continue;
    const shots = statInt(stats, `total_shots_${weapon}`);
    const hits = statInt(stats, `total_hits_${weapon}`);
    weapons.push({
      weapon,
      kills,
      shots,
      hits,
      accuracyPercent: percentOf(hits, shots),
    });
  }
  weapons.sort((a, b) => b.kills - a.kills || a.weapon.localeCompare(b.weapon));
  return weapons;
}

function mapsFrom(stats: Map<string, number>): PlayerMap[] {
  const names = new Set<string>();
  for (const name of stats.keys()) {
    const match = name.match(/^total_(?:wins|rounds)_map_(.+)$/);
    if (match) names.add(match[1]);
  }
  const maps: PlayerMap[] = [];
  for (const map of names) {
    const wins = statInt(stats, `total_wins_map_${map}`);
    const rounds = statInt(stats, `total_rounds_map_${map}`);
    maps.push({
      map,
      wins,
      rounds,
      winPercent: percentOf(wins, rounds),
    });
  }
  maps.sort((a, b) =>
    (b.rounds ?? -1) - (a.rounds ?? -1) || a.map.localeCompare(b.map)
  );
  return maps;
}

function lastMatchFrom(stats: Map<string, number>): LastMatch | null {
  const present = [...stats.keys()].some((name) =>
    name.startsWith("last_match_")
  );
  if (!present) return null;
  return {
    kills: statInt(stats, "last_match_kills"),
    deaths: statInt(stats, "last_match_deaths"),
    damage: statInt(stats, "last_match_damage"),
    rounds: statInt(stats, "last_match_rounds"),
    wins: statInt(stats, "last_match_wins"),
    ctWins: statInt(stats, "last_match_ct_wins"),
    tWins: statInt(stats, "last_match_t_wins"),
    moneySpent: statInt(stats, "last_match_money_spent"),
    favoriteWeaponId: statInt(stats, "last_match_favweapon_id"),
    favoriteWeaponKills: statInt(stats, "last_match_favweapon_kills"),
  };
}

function parsePopulation(payload: unknown): number {
  const response = asRecord(asRecord(payload)?.response);
  const count = whole(response?.player_count);
  if (response?.result !== 1 || count === null) {
    throw permanent("Steam player-count response has no player_count");
  }
  return count;
}

function parseGlobalAchievements(
  payload: unknown,
): { name: string; percent: number }[] {
  const root = asRecord(asRecord(payload)?.achievementpercentages);
  const rows = root?.achievements;
  if (!Array.isArray(rows)) {
    throw permanent("Steam global achievement response has no achievements");
  }
  const achievements: { name: string; percent: number }[] = [];
  for (const row of rows) {
    const record = asRecord(row);
    const name = text(record?.name);
    const percent = finite(record?.percent);
    if (!name || percent === null) continue;
    achievements.push({ name, percent: round2(percent) });
  }
  return achievements;
}

function parseMapPlaytime(payload: unknown): ParsedMaps {
  const result = asRecord(asRecord(payload)?.result);
  const keys = result?.Keys;
  const rows = result?.Rows;
  if (!Array.isArray(keys) || !Array.isArray(rows)) {
    throw permanent("Steam map playtime response has no Keys and Rows");
  }
  const index = new Map<string, number>();
  keys.forEach((key, i) => {
    if (typeof key === "string") index.set(key, i);
  });
  const nameAt = index.get("MapName");
  const percentAt = index.get("RelativePercentage");
  const startAt = index.get("IntervalStartTimeStamp");
  if (nameAt === undefined || percentAt === undefined) {
    throw permanent(
      "Steam map playtime response is missing MapName or RelativePercentage",
    );
  }
  let intervalStart: string | null = null;
  const maps: { map: string; percent: number }[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const map = text(row[nameAt]) ??
      (typeof row[nameAt] === "number" ? String(row[nameAt]) : null);
    const percent = finite(row[percentAt]);
    if (!map || percent === null) continue;
    if (intervalStart === null && startAt !== undefined) {
      intervalStart = unixToIso(row[startAt]);
    }
    maps.push({ map, percent: round2(percent) });
  }
  return { intervalStart, maps };
}

function serviceRows(
  source: Record<string, unknown> | null,
): Omit<ServiceStatus, "fetchedAt">[] {
  if (!source) return [];
  const rows: Omit<ServiceStatus, "fetchedAt">[] = [];
  for (const [name, status] of Object.entries(source)) {
    if (typeof status !== "string" || status.length === 0) continue;
    rows.push({ name, status, latency: null });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

function parseServerStatus(payload: unknown): ParsedServers {
  const result = asRecord(asRecord(payload)?.result);
  if (!result) throw permanent("Steam server status response has no result");
  const matchmaking = asRecord(result.matchmaking);
  if (!matchmaking) {
    throw permanent("Steam server status response has no matchmaking");
  }
  const app = asRecord(result.app);
  const services = serviceRows(asRecord(result.services));
  const perfect = asRecord(result.perfectworld);
  const logon = asRecord(perfect?.logon);
  const purchase = asRecord(perfect?.purchase);
  if (text(logon?.availability)) {
    services.push({
      name: "Perfect World logon",
      status: text(logon?.availability) as string,
      latency: text(logon?.latency),
    });
  }
  if (text(purchase?.availability)) {
    services.push({
      name: "Perfect World purchase",
      status: text(purchase?.availability) as string,
      latency: text(purchase?.latency),
    });
  }
  services.sort((a, b) => a.name.localeCompare(b.name));

  const centers = asRecord(result.datacenters) ?? asRecord(result.servers);
  const datacenters: Omit<Datacenter, "fetchedAt">[] = [];
  if (centers) {
    for (const [name, value] of Object.entries(centers)) {
      const row = asRecord(value);
      const capacity = text(row?.capacity);
      const load = text(row?.load);
      if (!capacity || !load) continue;
      datacenters.push({ name, capacity, load });
    }
  }
  datacenters.sort((a, b) => a.name.localeCompare(b.name));

  return {
    matchmaking: {
      appId: CS2_APP_ID,
      appVersion: whole(app?.version),
      reportedAt: unixToIso(app?.timestamp),
      scheduler: text(matchmaking.scheduler),
      onlineServers: whole(matchmaking.online_servers),
      onlinePlayers: whole(matchmaking.online_players),
      searchingPlayers: whole(matchmaking.searching_players),
      searchSecondsAvg: finite(matchmaking.search_seconds_avg),
    },
    services,
    datacenters,
  };
}

function visibilityOf(value: unknown): string {
  const n = whole(value);
  if (n === 3) return "public";
  if (n === 2) return "friends";
  if (n === 1) return "private";
  return "unknown";
}

function personaStateOf(value: unknown): string {
  const n = whole(value);
  if (n === null || n < 0 || n >= PERSONA_STATE.length) return "unknown";
  return PERSONA_STATE[n];
}

function parseProfile(payload: unknown, requestedId: string): Profile {
  const players = asRecord(payload)?.response;
  const list = asRecord(players)?.players;
  const player = Array.isArray(list) ? asRecord(list[0]) : null;
  if (!player) {
    throw permanent(`Steam has no profile for ${requestedId}`);
  }
  const steamId = text(player.steamid) ?? requestedId;
  const gameId = player.gameid;
  return {
    steamId,
    personaName: text(player.personaname),
    profileUrl: text(player.profileurl),
    visibility: visibilityOf(player.communityvisibilitystate),
    personaState: personaStateOf(player.personastate),
    playingCs2: gameId === 730 || gameId === "730",
  };
}

function parseStatEntries(payload: unknown): {
  steamId: string | null;
  gameName: string;
  entries: StatEntry[];
} {
  const playerstats = asRecord(asRecord(payload)?.playerstats);
  if (!playerstats) {
    throw permanent("Steam player stats response has no playerstats");
  }
  const error = text(playerstats.error);
  if (error) throw permanent(`Steam player stats failed: ${error}`);
  if (playerstats.success === false) {
    throw permanent("Steam player stats reported success=false");
  }
  if (!Array.isArray(playerstats.stats)) {
    throw permanent(
      "Steam returned no CS2 stats. The profile's game details may be private",
    );
  }
  const entries: StatEntry[] = [];
  for (const row of playerstats.stats) {
    const record = asRecord(row);
    const name = text(record?.name);
    const value = finite(record?.value);
    if (!name || value === null) continue;
    entries.push({ name, value });
  }
  return {
    steamId: text(playerstats.steamID),
    gameName: text(playerstats.gameName) ?? "Counter-Strike 2",
    entries,
  };
}

function buildPlayerStats(
  profile: Profile,
  parsed: ReturnType<typeof parseStatEntries>,
  fetchedAt: string,
): PlayerStats {
  const stats = statMap(parsed.entries);
  const kills = statInt(stats, "total_kills");
  const deaths = statInt(stats, "total_deaths");
  const headshotKills = statInt(stats, "total_kills_headshot");
  const shotsFired = statInt(stats, "total_shots_fired");
  const shotsHit = statInt(stats, "total_shots_hit");
  const matchesPlayed = statInt(stats, "total_matches_played");
  const matchesWon = statInt(stats, "total_matches_won");
  return {
    appId: CS2_APP_ID,
    steamId: parsed.steamId ?? profile.steamId,
    personaName: profile.personaName,
    profileUrl: profile.profileUrl,
    visibility: profile.visibility,
    personaState: profile.personaState,
    playingCs2: profile.playingCs2,
    gameName: parsed.gameName,
    kills,
    deaths,
    killDeathRatio: ratio(kills, deaths),
    headshotKills,
    headshotPercent: percentOf(headshotKills, kills),
    shotsFired,
    shotsHit,
    accuracyPercent: percentOf(shotsHit, shotsFired),
    roundWins: statInt(stats, "total_wins"),
    roundsPlayed: statInt(stats, "total_rounds_played"),
    matchesPlayed,
    matchesWon,
    matchWinPercent: percentOf(matchesWon, matchesPlayed),
    mvps: statInt(stats, "total_mvps"),
    damageDone: statInt(stats, "total_damage_done"),
    timePlayedSeconds: statInt(stats, "total_time_played"),
    bombsPlanted: statInt(stats, "total_planted_bombs"),
    bombsDefused: statInt(stats, "total_defused_bombs"),
    moneyEarned: statInt(stats, "total_money_earned"),
    weapons: weaponsFrom(stats),
    maps: mapsFrom(stats),
    lastMatch: lastMatchFrom(stats),
    stats: parsed.entries,
    fetchedAt,
  };
}

function parseRawAchievements(payload: unknown): RawAchievement[] {
  const playerstats = asRecord(asRecord(payload)?.playerstats);
  if (!playerstats) {
    throw permanent("Steam achievement response has no playerstats");
  }
  const error = text(playerstats.error);
  if (error) throw permanent(`Steam achievements failed: ${error}`);
  if (playerstats.success === false) {
    throw permanent("Steam achievements reported success=false");
  }
  if (!Array.isArray(playerstats.achievements)) {
    throw permanent(
      "Steam returned no CS2 achievements. The profile's game details may be private",
    );
  }
  const achievements: RawAchievement[] = [];
  for (const row of playerstats.achievements) {
    const record = asRecord(row);
    const apiName = text(record?.apiname);
    if (!apiName) continue;
    const unlocktime = whole(record?.unlocktime) ?? 0;
    achievements.push({
      apiName,
      achieved: record?.achieved === 1 || record?.achieved === true,
      unlocktime,
    });
  }
  return achievements;
}

function indexSchema(payload: unknown): Map<string, SchemaAchievement> {
  const game = asRecord(asRecord(payload)?.game);
  const available = asRecord(game?.availableGameStats);
  const rows = available?.achievements;
  const index = new Map<string, SchemaAchievement>();
  if (!Array.isArray(rows)) return index;
  for (const row of rows) {
    const record = asRecord(row);
    const name = text(record?.name);
    const displayName = text(record?.displayName);
    if (!name || !displayName) continue;
    index.set(name, {
      displayName,
      description: text(record?.description),
      hidden: record?.hidden === 1 || record?.hidden === true,
      iconUrl: text(record?.icon),
    });
  }
  return index;
}

async function pause(ctx: ExecContext, pace: Pace): Promise<void> {
  const spacing = clampInt(ctx.globalArgs.requestSpacingMs, 100, 0, 5000);
  if (pace.calls > 0 && spacing > 0) {
    if (ctx.signal?.aborted) throw ctx.signal.reason ?? permanent("aborted");
    await new Promise((resolve) => setTimeout(resolve, spacing));
  }
  pace.calls += 1;
}

async function steamGet(
  ctx: ExecContext,
  pace: Pace,
  what: string,
  iface: string,
  query: Record<string, string>,
): Promise<unknown> {
  await pause(ctx, pace);
  const base = (ctx.globalArgs.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(`${base}/${iface}`);
  } catch {
    throw permanent(`Steam base URL is invalid: ${base}`);
  }
  url.searchParams.set("format", "json");
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }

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
      `Steam ${what} request failed (transient): ${
        redact(message, ctx.globalArgs.apiKey)
      }`,
    );
  }

  const body = await response.text();
  const safe = redact(summarize(body), ctx.globalArgs.apiKey);
  if (!response.ok) {
    const kind = isTransient(response.status) ? "transient" : "permanent";
    throw new Error(
      `Steam ${what} failed (${kind}): HTTP ${response.status} — ${safe}`,
    );
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(
      `Steam ${what} returned non-JSON (permanent): HTTP ${response.status} — ${safe}`,
    );
  }
}

async function resolveSteamId(
  ctx: ExecContext,
  pace: Pace,
  player: string,
  key: string,
): Promise<string> {
  const identified = identifyPlayer(player);
  if ("steamId" in identified) return identified.steamId;
  const payload = await steamGet(ctx, pace, "ResolveVanityURL", RESOLVE, {
    key,
    vanityurl: identified.vanity,
    url_type: "1",
  });
  const response = asRecord(asRecord(payload)?.response);
  const steamId = text(response?.steamid);
  if (response?.success === 1 && steamId && /^\d{17}$/.test(steamId)) {
    return steamId;
  }
  throw permanent(
    `Steam has no profile for vanity "${identified.vanity.slice(0, 64)}"`,
  );
}

async function loadProfile(
  ctx: ExecContext,
  pace: Pace,
  steamId: string,
  key: string,
): Promise<Profile> {
  const payload = await steamGet(ctx, pace, "GetPlayerSummaries", SUMMARIES, {
    key,
    steamids: steamId,
  });
  return parseProfile(payload, steamId);
}

function mapQuery(args: {
  interval?: string;
  gamemode?: string;
  mapgroup?: string;
}): MapQuery {
  return {
    interval: args.interval ?? "week",
    gamemode: args.gamemode ?? "competitive",
    mapgroup: args.mapgroup ?? "operation",
  };
}

async function save(
  ctx: ExecContext,
  spec: string,
  name: string,
  data: object,
): Promise<DataHandle> {
  return await ctx.writeResource(spec, name, asData(data));
}

async function runPopulation(
  _args: Record<string, never>,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  ctx.logger?.info("Fetching CS2 current player count");
  const payload = await steamGet(
    ctx,
    { calls: 0 },
    "GetNumberOfCurrentPlayers",
    POPULATION,
    { appid: String(CS2_APP_ID) },
  );
  const record: Population = {
    appId: CS2_APP_ID,
    playerCount: parsePopulation(payload),
    fetchedAt: new Date().toISOString(),
  };
  ctx.logger?.info("Recorded CS2 player count {count}", {
    count: record.playerCount,
  });
  return {
    dataHandles: [await save(ctx, "population", "population-current", record)],
  };
}

async function runGlobals(
  _args: Record<string, never>,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  ctx.logger?.info("Fetching CS2 global achievement rates");
  const fetchedAt = new Date().toISOString();
  const payload = await steamGet(
    ctx,
    { calls: 0 },
    "GetGlobalAchievementPercentagesForApp",
    GLOBALS,
    { gameid: String(CS2_APP_ID) },
  );
  const rows = parseGlobalAchievements(payload);
  const summary: GlobalSummary = {
    appId: CS2_APP_ID,
    count: rows.length,
    fetchedAt,
  };
  const handles: DataHandle[] = [
    await save(ctx, "globalSummary", "globals-current", summary),
  ];
  for (const row of rows) {
    const record: GlobalAchievement = {
      appId: CS2_APP_ID,
      name: row.name,
      percent: row.percent,
      fetchedAt,
    };
    handles.push(
      await save(
        ctx,
        "globalAchievement",
        `global-${instanceToken(row.name)}`,
        record,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} CS2 global achievement rates", {
    count: rows.length,
  });
  return { dataHandles: handles };
}

async function runMaps(
  args: { interval?: string; gamemode?: string; mapgroup?: string },
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const key = requireKey(ctx);
  const query = mapQuery(args);
  ctx.logger?.info("Fetching CS2 map playtime for {interval} {mode}", {
    interval: query.interval,
    mode: query.gamemode,
  });
  const fetchedAt = new Date().toISOString();
  const payload = await steamGet(
    ctx,
    { calls: 0 },
    "GetGameMapsPlaytime",
    MAPS,
    { key, ...query },
  );
  const parsed = parseMapPlaytime(payload);
  const summary: MapSummary = {
    appId: CS2_APP_ID,
    interval: query.interval,
    gamemode: query.gamemode,
    mapgroup: query.mapgroup,
    mapCount: parsed.maps.length,
    intervalStart: parsed.intervalStart,
    fetchedAt,
  };
  const handles: DataHandle[] = [
    await save(
      ctx,
      "mapSummary",
      `maps-${query.interval}-${query.gamemode}-${
        instanceToken(query.mapgroup)
      }`,
      summary,
    ),
  ];
  for (const row of parsed.maps) {
    const record: MapPlay = {
      appId: CS2_APP_ID,
      interval: query.interval,
      gamemode: query.gamemode,
      mapgroup: query.mapgroup,
      map: row.map,
      percent: row.percent,
      intervalStart: parsed.intervalStart,
      fetchedAt,
    };
    handles.push(
      await save(
        ctx,
        "mapPlay",
        `map-${query.interval}-${query.gamemode}-${
          instanceToken(query.mapgroup)
        }-${instanceToken(row.map)}`,
        record,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} CS2 map playtime rows", {
    count: parsed.maps.length,
  });
  return { dataHandles: handles };
}

async function runServers(
  _args: Record<string, never>,
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const key = requireKey(ctx);
  ctx.logger?.info("Fetching CS2 server status");
  const fetchedAt = new Date().toISOString();
  const payload = await steamGet(
    ctx,
    { calls: 0 },
    "GetGameServersStatus",
    SERVERS,
    { key },
  );
  const parsed = parseServerStatus(payload);
  const matchmaking: Matchmaking = { ...parsed.matchmaking, fetchedAt };
  const handles: DataHandle[] = [
    await save(ctx, "matchmaking", "matchmaking-current", matchmaking),
  ];
  for (const service of parsed.services) {
    const record: ServiceStatus = { ...service, fetchedAt };
    handles.push(
      await save(
        ctx,
        "service",
        `service-${instanceToken(service.name)}`,
        record,
      ),
    );
  }
  for (const center of parsed.datacenters) {
    const record: Datacenter = { ...center, fetchedAt };
    handles.push(
      await save(
        ctx,
        "datacenter",
        `datacenter-${instanceToken(center.name)}`,
        record,
      ),
    );
  }
  ctx.logger?.info("Recorded CS2 server status for {datacenters} datacenters", {
    datacenters: parsed.datacenters.length,
  });
  return { dataHandles: handles };
}

async function runStats(
  args: { player: string },
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const key = requireKey(ctx);
  const pace: Pace = { calls: 0 };
  const steamId = await resolveSteamId(ctx, pace, args.player, key);
  ctx.logger?.info("Fetching CS2 stats for {steamId}", { steamId });
  const profile = await loadProfile(ctx, pace, steamId, key);
  const payload = await steamGet(ctx, pace, "GetUserStatsForGame", USER_STATS, {
    key,
    steamid: profile.steamId,
    appid: String(CS2_APP_ID),
  });
  const record = buildPlayerStats(
    profile,
    parseStatEntries(payload),
    new Date().toISOString(),
  );
  ctx.logger?.info("Recorded CS2 stats for {steamId}", {
    steamId: record.steamId,
  });
  return {
    dataHandles: [
      await save(ctx, "playerStats", `stats-${record.steamId}`, record),
    ],
  };
}

async function runAchievements(
  args: { player: string },
  ctx: ExecContext,
): Promise<{ dataHandles: DataHandle[] }> {
  const key = requireKey(ctx);
  const pace: Pace = { calls: 0 };
  const steamId = await resolveSteamId(ctx, pace, args.player, key);
  ctx.logger?.info("Fetching CS2 achievements for {steamId}", { steamId });
  const profile = await loadProfile(ctx, pace, steamId, key);
  const payload = await steamGet(
    ctx,
    pace,
    "GetPlayerAchievements",
    PLAYER_ACHIEVEMENTS,
    {
      key,
      steamid: profile.steamId,
      appid: String(CS2_APP_ID),
      l: "english",
    },
  );
  const raw = parseRawAchievements(payload);
  let schema = new Map<string, SchemaAchievement>();
  try {
    const schemaPayload = await steamGet(
      ctx,
      pace,
      "GetSchemaForGame",
      SCHEMA,
      { key, appid: String(CS2_APP_ID), l: "english" },
    );
    schema = indexSchema(schemaPayload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.logger?.warning?.("CS2 achievement names unavailable: {error}", {
      error: redact(message, key),
    });
  }

  const fetchedAt = new Date().toISOString();
  const unlocked = raw.filter((row) => row.achieved).length;
  const summary: AchievementSummary = {
    appId: CS2_APP_ID,
    steamId: profile.steamId,
    personaName: profile.personaName,
    total: raw.length,
    unlocked,
    percent: percentOf(unlocked, raw.length),
    fetchedAt,
  };
  const handles: DataHandle[] = [
    await save(
      ctx,
      "achievementSummary",
      `achievements-${profile.steamId}`,
      summary,
    ),
  ];
  for (const row of raw) {
    const known = schema.get(row.apiName);
    const record: Achievement = {
      appId: CS2_APP_ID,
      steamId: profile.steamId,
      apiName: row.apiName,
      displayName: known?.displayName ?? row.apiName,
      description: known?.description ?? null,
      achieved: row.achieved,
      unlockedAt: row.achieved ? unixToIso(row.unlocktime) : null,
      hidden: known ? known.hidden : null,
      iconUrl: known?.iconUrl ?? null,
      fetchedAt,
    };
    handles.push(
      await save(
        ctx,
        "achievement",
        `unlock-${profile.steamId}-${instanceToken(row.apiName)}`,
        record,
      ),
    );
  }
  ctx.logger?.info("Recorded {count} CS2 achievements for {steamId}", {
    count: raw.length,
    steamId: profile.steamId,
  });
  return { dataHandles: handles };
}

/** Counter-Strike 2 stats from the Steam Web API (app 730). */
export const model = {
  type: "@jamesakeech/counter-strike-2",
  version: "2026.12.10.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    population: {
      description: "Players currently in Counter-Strike 2",
      schema: PopulationSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    globalSummary: {
      description: "How many global CS2 achievement rates were stored",
      schema: GlobalSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    globalAchievement: {
      description: "Share of CS2 players who have unlocked one achievement",
      schema: GlobalAchievementSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    mapSummary: {
      description: "Operation map playtime pull for one interval and mode",
      schema: MapSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    mapPlay: {
      description: "One operation map's share of playtime",
      schema: MapPlaySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    matchmaking: {
      description: "Official CS2 matchmaking totals and app version",
      schema: MatchmakingSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    service: {
      description: "Status of one CS2 or Steam service",
      schema: ServiceSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    datacenter: {
      description: "Capacity and load for one CS2 datacenter",
      schema: DatacenterSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    playerStats: {
      description: "One player's Counter-Strike 2 lifetime stats",
      schema: PlayerStatsSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    achievementSummary: {
      description: "How many CS2 achievements a player has unlocked",
      schema: AchievementSummarySchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
    achievement: {
      description: "One CS2 achievement on a player's profile",
      schema: AchievementSchema,
      lifetime: "infinite",
      garbageCollection: 30,
    },
  },
  methods: {
    population: {
      description:
        "Record how many people are in Counter-Strike 2 right now. " +
        "Uses ISteamUserStats/GetNumberOfCurrentPlayers for app 730. " +
        "No API key. Writes population-current.",
      kind: "read" as const,
      arguments: z.object({}),
      execute: runPopulation,
    },
    globals: {
      description: "Record global CS2 achievement unlock rates. Uses " +
        "GetGlobalAchievementPercentagesForApp for app 730. No API key. " +
        "Writes globals-current and one global-<name> per achievement.",
      kind: "read" as const,
      arguments: z.object({}),
      execute: runGlobals,
    },
    maps: {
      description: "Record official operation-map playtime shares. Uses " +
        "ICSGOServers_730/GetGameMapsPlaytime. Requires a Steam Web API key. " +
        "Writes a map summary and one map record per row. An empty Rows " +
        "array still writes the summary with mapCount 0.",
      kind: "read" as const,
      arguments: MapArgs,
      execute: runMaps,
    },
    servers: {
      description:
        "Record CS2 matchmaking totals, service status, and datacenter " +
        "load. Uses ICSGOServers_730/GetGameServersStatus. Requires a Steam " +
        "Web API key. Writes matchmaking-current, one service, and one " +
        "datacenter per region.",
      kind: "read" as const,
      arguments: z.object({}),
      execute: runServers,
    },
    stats: {
      description: "Record one player's Counter-Strike 2 lifetime stats from " +
        "GetUserStatsForGame (app 730), including headline ratios, weapons, " +
        "maps, the last match, and every raw stat. Requires a Steam Web API " +
        "key and public game details. player is a SteamID64, vanity, or " +
        "profile URL. Writes stats-<steamId>.",
      kind: "read" as const,
      arguments: PlayerArgs,
      execute: runStats,
    },
    achievements: {
      description: "Record one player's Counter-Strike 2 achievements from " +
        "GetPlayerAchievements, with display names from GetSchemaForGame " +
        "when that call succeeds. Requires a Steam Web API key and public " +
        "game details. Writes achievements-<steamId> and one " +
        "unlock-<steamId>-<name> per achievement.",
      kind: "read" as const,
      arguments: PlayerArgs,
      execute: runAchievements,
    },
  },
};
