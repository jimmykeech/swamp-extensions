/**
 * Unit tests for @jamesakeech/counter-strike-2.
 *
 * Fetch is stubbed. No Steam key or live account is required.
 *
 * @module
 */
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { model } from "./counter_strike.ts";

// deno-lint-ignore no-explicit-any
const methods = model.methods as any;

// deno-lint-ignore no-explicit-any
type Written = { specName: string; name: string; data: Record<string, any> };

const STEAM_ID = "76561197960287930";
const KEY = "test-key";

const GLOBAL = {
  apiKey: KEY,
  baseUrl: "https://api.steampowered.com",
  userAgent: "test-agent",
  requestSpacingMs: 0,
};

const PUBLIC = {
  baseUrl: "https://api.steampowered.com",
  userAgent: "test-agent",
  requestSpacingMs: 0,
};

type RouteResult = { status?: number; body?: string };

/** Install a fetch stub returning `route()` for the duration of `fn`. */
async function withFetch(
  route: (url: string) => RouteResult,
  fn: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    const { status = 200, body = "" } = route(url);
    return Promise.resolve(
      new Response(body, {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function json(body: unknown): RouteResult {
  return { body: JSON.stringify(body) };
}

const POPULATION = {
  response: { player_count: 482907, result: 1 },
};

const GLOBALS = {
  achievementpercentages: {
    achievements: [{ name: "PLAY_CS2", percent: "41.5" }],
  },
};

const MAPS = {
  result: {
    Keys: ["IntervalStartTimeStamp", "MapName", "RelativePercentage"],
    Rows: [
      [1510444800, "cs_agency", 39.3805309734513287],
      [1510444800, "de_lite", 2.90771175726927922],
    ],
  },
};

const SERVERS = {
  result: {
    app: { version: 13767, timestamp: 1599978873 },
    services: {
      SessionsLogon: "normal",
      SteamCommunity: "delayed",
    },
    datacenters: {
      "EU West": { capacity: "full", load: "idle" },
      Australia: { capacity: "full", load: "low" },
    },
    matchmaking: {
      scheduler: "normal",
      online_servers: 199737,
      online_players: 468242,
      searching_players: 9950,
      search_seconds_avg: 89,
    },
    perfectworld: {
      logon: { availability: "online", latency: "normal" },
      purchase: { availability: "online", latency: "normal" },
    },
  },
};

const SUMMARY = {
  response: {
    players: [{
      steamid: STEAM_ID,
      personaname: "Gabe",
      profileurl: "https://steamcommunity.com/id/gabe/",
      communityvisibilitystate: 3,
      personastate: 1,
      gameid: "730",
    }],
  },
};

const STATS = {
  playerstats: {
    steamID: STEAM_ID,
    gameName: "Counter-Strike 2",
    stats: [
      { name: "total_kills", value: 100 },
      { name: "total_deaths", value: 40 },
      { name: "total_kills_headshot", value: 25 },
      { name: "total_shots_fired", value: 200 },
      { name: "total_shots_hit", value: 50 },
      { name: "total_wins", value: 80 },
      { name: "total_rounds_played", value: 120 },
      { name: "total_matches_played", value: 10 },
      { name: "total_matches_won", value: 6 },
      { name: "total_mvps", value: 3 },
      { name: "total_damage_done", value: 5000 },
      { name: "total_time_played", value: 3600 },
      { name: "total_planted_bombs", value: 4 },
      { name: "total_defused_bombs", value: 2 },
      { name: "total_money_earned", value: 9000 },
      { name: "total_kills_ak47", value: 30 },
      { name: "total_shots_ak47", value: 90 },
      { name: "total_hits_ak47", value: 40 },
      { name: "total_kills_hegrenade", value: 5 },
      { name: "total_wins_map_de_dust2", value: 7 },
      { name: "total_rounds_map_de_dust2", value: 16 },
      { name: "last_match_kills", value: 20 },
      { name: "last_match_deaths", value: 15 },
      { name: "last_match_damage", value: 2100 },
      { name: "last_match_rounds", value: 24 },
      { name: "last_match_wins", value: 13 },
      { name: "last_match_ct_wins", value: 8 },
      { name: "last_match_t_wins", value: 5 },
      { name: "last_match_money_spent", value: 4000 },
      { name: "last_match_favweapon_id", value: 7 },
      { name: "last_match_favweapon_kills", value: 12 },
    ],
  },
};

const ACHIEVEMENTS = {
  playerstats: {
    steamID: STEAM_ID,
    gameName: "Counter-Strike 2",
    success: true,
    achievements: [
      { apiname: "PLAY_CS2", achieved: 1, unlocktime: 1700000000 },
      { apiname: "WIN_BOMB_PLANT", achieved: 0, unlocktime: 0 },
    ],
  },
};

const SCHEMA = {
  game: {
    availableGameStats: {
      achievements: [{
        name: "PLAY_CS2",
        displayName: "A New Beginning",
        hidden: 0,
        description: "Launch Counter-Strike 2",
        icon: "https://example.test/play.jpg",
      }],
    },
  },
};

function playerRoute(url: string): RouteResult {
  if (url.includes("ResolveVanityURL")) {
    return json({ response: { success: 1, steamid: STEAM_ID } });
  }
  if (url.includes("GetPlayerSummaries")) return json(SUMMARY);
  if (url.includes("GetUserStatsForGame")) return json(STATS);
  if (url.includes("GetPlayerAchievements")) return json(ACHIEVEMENTS);
  if (url.includes("GetSchemaForGame")) return json(SCHEMA);
  return { status: 404, body: "unexpected" };
}

Deno.test("population records the live player count", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch((url) => {
    assertEquals(url.includes("key="), false);
    assertStringIncludes(url, "appid=730");
    return json(POPULATION);
  }, async () => {
    await methods.population.execute({}, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 1);
  assertEquals(written[0].specName, "population");
  assertEquals(written[0].name, "population-current");
  assertEquals(written[0].data.appId, 730);
  assertEquals(written[0].data.playerCount, 482907);
});

Deno.test("globals parses percent strings and keys by achievement name", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch(() => json(GLOBALS), async () => {
    await methods.globals.execute({}, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 2);
  assertEquals(written[0].name, "globals-current");
  assertEquals(written[0].data.count, 1);
  assertEquals(written[1].specName, "globalAchievement");
  assertEquals(written[1].name, "global-play-cs2");
  assertEquals(written[1].data.name, "PLAY_CS2");
  assertEquals(written[1].data.percent, 41.5);
});

Deno.test("maps stores operation playtime rows and a summary", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch((url) => {
    assertStringIncludes(url, "mapgroup=operation");
    assertStringIncludes(url, "interval=week");
    assertStringIncludes(url, "gamemode=competitive");
    return json(MAPS);
  }, async () => {
    await methods.maps.execute({}, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 3);
  assertEquals(written[0].name, "maps-week-competitive-operation");
  assertEquals(written[0].data.mapCount, 2);
  assertEquals(written[0].data.intervalStart, "2017-11-12T00:00:00.000Z");
  assertEquals(written[1].name, "map-week-competitive-operation-cs-agency");
  assertEquals(written[1].data.map, "cs_agency");
  assertEquals(written[1].data.percent, 39.38);
  assertEquals(written[2].data.map, "de_lite");
  assertEquals(written[2].data.percent, 2.91);
});

Deno.test("maps refuses to call Steam without an API key", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  let calls = 0;
  await withFetch(() => {
    calls += 1;
    return json(MAPS);
  }, async () => {
    await assertRejects(
      () => methods.maps.execute({}, context),
      Error,
      "permanent",
    );
  });
  assertEquals(calls, 0);
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("servers records matchmaking, services, and datacenters", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch(() => json(SERVERS), async () => {
    await methods.servers.execute({}, context);
  });
  const written = getWrittenResources() as Written[];
  const names = written.map((row) => row.name);
  assertEquals(names[0], "matchmaking-current");
  assertEquals(written[0].data.onlinePlayers, 468242);
  assertEquals(written[0].data.searchSecondsAvg, 89);
  assertEquals(written[0].data.appVersion, 13767);
  assertEquals(written[0].data.reportedAt, "2020-09-13T06:34:33.000Z");
  assertEquals(names.includes("datacenter-eu-west"), true);
  assertEquals(names.includes("service-sessionslogon"), true);
  assertEquals(names.includes("service-perfect-world-logon"), true);
  const eu = written.find((row) => row.name === "datacenter-eu-west");
  if (!eu) throw new Error("missing EU West datacenter");
  assertEquals(eu.data.name, "EU West");
  assertEquals(eu.data.capacity, "full");
  assertEquals(eu.data.load, "idle");
});

Deno.test("servers redacts the API key from Steam errors", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch(() => ({
    status: 403,
    body: `<h1>Forbidden</h1> bad ${KEY}`,
  }), async () => {
    const error = await assertRejects(
      () => methods.servers.execute({}, context),
      Error,
      "HTTP 403",
    );
    assertEquals(error.message.includes(KEY), false);
    assertStringIncludes(error.message, "[redacted]");
    assertStringIncludes(error.message, "permanent");
  });
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("stats resolves a vanity and computes ratios", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return playerRoute(url);
  }, async () => {
    await methods.stats.execute({ player: "gaben" }, context);
  });
  assertEquals(seen.some((url) => url.includes("ResolveVanityURL")), true);
  assertEquals(seen.some((url) => url.includes("vanityurl=gaben")), true);
  const written = getWrittenResources() as Written[];
  assertEquals(written.length, 1);
  assertEquals(written[0].specName, "playerStats");
  assertEquals(written[0].name, `stats-${STEAM_ID}`);
  const data = written[0].data;
  assertEquals(data.personaName, "Gabe");
  assertEquals(data.visibility, "public");
  assertEquals(data.personaState, "online");
  assertEquals(data.playingCs2, true);
  assertEquals(data.kills, 100);
  assertEquals(data.deaths, 40);
  assertEquals(data.killDeathRatio, 2.5);
  assertEquals(data.headshotPercent, 25);
  assertEquals(data.accuracyPercent, 25);
  assertEquals(data.matchWinPercent, 60);
  assertEquals(data.weapons.length, 2);
  assertEquals(data.weapons[0].weapon, "ak47");
  assertEquals(data.weapons[0].accuracyPercent, 44.44);
  assertEquals(data.weapons[1].weapon, "hegrenade");
  assertEquals(data.weapons[1].shots, null);
  assertEquals(data.maps[0].map, "de_dust2");
  assertEquals(data.maps[0].winPercent, 43.75);
  assertEquals(data.lastMatch.kills, 20);
  assertEquals(data.lastMatch.favoriteWeaponId, 7);
  assertEquals(
    data.stats.some((row: { name: string }) => row.name === "total_kills"),
    true,
  );
});

Deno.test("stats accepts a profile URL without resolving a vanity", async () => {
  const { context } = createModelTestContext({ globalArgs: GLOBAL });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return playerRoute(url);
  }, async () => {
    await methods.stats.execute({
      player: `https://steamcommunity.com/profiles/${STEAM_ID}/`,
    }, context);
  });
  assertEquals(seen.some((url) => url.includes("ResolveVanityURL")), false);
});

Deno.test("stats writes nothing when the profile hides game details", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch((url) => {
    if (url.includes("GetUserStatsForGame")) {
      return json({
        playerstats: { error: "Profile is not public" },
      });
    }
    return playerRoute(url);
  }, async () => {
    await assertRejects(
      () => methods.stats.execute({ player: STEAM_ID }, context),
      Error,
      "Profile is not public",
    );
  });
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("stats rejects text that is not a Steam id or vanity", async () => {
  const { context } = createModelTestContext({ globalArgs: GLOBAL });
  let calls = 0;
  await withFetch(() => {
    calls += 1;
    return json(STATS);
  }, async () => {
    await assertRejects(
      () => methods.stats.execute({ player: "nope!" }, context),
      Error,
      "permanent",
    );
  });
  assertEquals(calls, 0);
});

Deno.test("achievements stores unlocks and schema display names", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch((url) => playerRoute(url), async () => {
    await methods.achievements.execute({ player: STEAM_ID }, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 3);
  assertEquals(written[0].name, `achievements-${STEAM_ID}`);
  assertEquals(written[0].data.total, 2);
  assertEquals(written[0].data.unlocked, 1);
  assertEquals(written[0].data.percent, 50);
  assertEquals(written[1].name, `unlock-${STEAM_ID}-play-cs2`);
  assertEquals(written[1].data.displayName, "A New Beginning");
  assertEquals(written[1].data.achieved, true);
  assertEquals(written[1].data.unlockedAt, "2023-11-14T22:13:20.000Z");
  assertEquals(written[1].data.hidden, false);
  assertEquals(written[2].data.apiName, "WIN_BOMB_PLANT");
  assertEquals(written[2].data.displayName, "WIN_BOMB_PLANT");
  assertEquals(written[2].data.achieved, false);
  assertEquals(written[2].data.unlockedAt, null);
  assertEquals(written[2].data.hidden, null);
});

Deno.test("a transient Steam status stays retryable", async () => {
  const { context } = createModelTestContext({ globalArgs: PUBLIC });
  await withFetch(() => ({ status: 503, body: "unavailable" }), async () => {
    await assertRejects(
      () => methods.population.execute({}, context),
      Error,
      "transient",
    );
  });
});
