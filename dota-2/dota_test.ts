/**
 * Unit tests for @jamesakeech/dota-2.
 *
 * Fetch is stubbed. No OpenDota or Steam key is required.
 *
 * @module
 */
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { model } from "./dota.ts";

// deno-lint-ignore no-explicit-any
const methods = model.methods as any;

const ACCOUNT = "42";
const STEAM = (76561197960265728n + 42n).toString();
const PEER = "7";
const PEER_STEAM = (76561197960265728n + 7n).toString();
const KEY = "od-test-key";
const STEAM_KEY = "steam-test-key";

const GLOBAL = {
  apiKey: KEY,
  steamApiKey: STEAM_KEY,
  baseUrl: "https://api.opendota.com/api",
  steamBaseUrl: "https://api.steampowered.com",
  userAgent: "test-agent",
  requestSpacingMs: 0,
};

const PUBLIC = {
  baseUrl: "https://api.opendota.com/api",
  steamBaseUrl: "https://api.steampowered.com",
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

const POPULATION = { response: { player_count: 425425, result: 1 } };

const PROFILE = {
  rank_tier: 75,
  leaderboard_rank: null,
  computed_mmr: 4185.068,
  mmr_estimate: { estimate: 4000 },
  profile: {
    account_id: 42,
    personaname: "Suma1L",
    name: "SumaiL",
    plus: true,
    steamid: STEAM,
    avatarfull: "https://example.test/a.jpg",
    profileurl: "https://steamcommunity.com/profiles/" + STEAM,
    last_login: "2024-01-02T03:04:05.000Z",
    loccountrycode: "US",
  },
};

const WL = { win: 3, lose: 1 };

const TOTALS = [
  { field: "kills", n: 4, sum: 20 },
  { field: "deaths", n: 4, sum: 8 },
  { field: "assists", n: 4, sum: 12 },
  { field: "kda", n: 4, sum: 10 },
  { field: "gold_per_min", n: 4, sum: 2000 },
  { field: "xp_per_min", n: 4, sum: 2400 },
  { field: "last_hits", n: 4, sum: 800 },
  { field: "denies", n: 4, sum: 40 },
  { field: "hero_damage", n: 4, sum: 40000 },
  { field: "tower_damage", n: 4, sum: 4000 },
  { field: "hero_healing", n: 4, sum: 400 },
  { field: "duration", n: 4, sum: 8000 },
];

const RECENT = [{
  match_id: 100,
  player_slot: 0,
  radiant_win: false,
  duration: 1800,
  game_mode: 22,
  lobby_type: 7,
  hero_id: 1,
  start_time: 1700000000,
  kills: 4,
  deaths: 2,
  assists: 6,
  gold_per_min: 500,
  xp_per_min: 600,
  hero_damage: 10000,
  tower_damage: 1000,
  hero_healing: 50,
  last_hits: 200,
  lane_role: 2,
  party_size: 2,
  leaver_status: 0,
  average_rank: 75,
}];

const HISTORY = [{
  match_id: 100,
  player_slot: 128,
  radiant_win: true,
  duration: 900,
  game_mode: 22,
  lobby_type: 7,
  hero_id: 1,
  start_time: 1700000000,
  kills: 1,
  deaths: 1,
  assists: 1,
}];

const CATALOG = [{
  id: 1,
  localized_name: "Anti-Mage",
  name: "npc_dota_hero_antimage",
}];

const HEROES = [{
  hero_id: 1,
  last_played: 1700000000,
  games: 4,
  win: 3,
  with_games: 2,
  with_win: 1,
  against_games: 5,
  against_win: 2,
}];

const PEERS = [{
  account_id: 7,
  personaname: "Cr1t-",
  name: "Cr1t-",
  games: 4,
  win: 3,
  with_games: 4,
  with_win: 3,
  against_games: 1,
  against_win: 0,
  with_gpm_sum: 2000,
  with_xpm_sum: 2400,
  last_played: 1700000000,
  avatarfull: "https://example.test/p.jpg",
}];

const SEARCH = [
  {
    account_id: 42,
    personaname: "Arteezy",
    avatarfull: "https://example.test/a.jpg",
    last_match_time: "2024-01-02T03:04:05.000Z",
    sml: 1,
  },
  { personaname: "missing" },
  {
    account_id: 7,
    personaname: "Other",
    avatarfull: "https://example.test/b.jpg",
    last_match_time: "not-a-date",
    sml: 0.25,
  },
];

const MATCH = {
  match_id: 100,
  duration: 1800,
  start_time: 1700000000,
  radiant_win: false,
  radiant_score: 10,
  dire_score: 20,
  game_mode: 22,
  lobby_type: 7,
  first_blood_time: 90,
  cluster: 271,
  region: 3,
  patch: 60,
  players: [
    {
      account_id: 42,
      player_slot: 0,
      hero_id: 1,
      kills: 1,
      deaths: 2,
      assists: 3,
      personaname: "A",
      gold_per_min: 300,
      level: 12,
      net_worth: 9000,
    },
    {
      account_id: null,
      player_slot: 128,
      hero_id: 2,
      kills: 4,
      deaths: 0,
      assists: 1,
    },
  ],
};

function route(url: string): RouteResult {
  const path = new URL(url).pathname;
  if (path.includes("GetNumberOfCurrentPlayers")) return json(POPULATION);
  if (path.includes("ResolveVanityURL")) {
    return json({ response: { success: 1, steamid: STEAM } });
  }
  if (path.endsWith("/players/42/wl")) return json(WL);
  if (path.endsWith("/players/42/totals")) return json(TOTALS);
  if (path.endsWith("/players/42/recentMatches")) return json(RECENT);
  if (path.endsWith("/players/42/matches")) return json(HISTORY);
  if (path.endsWith("/players/42/heroes")) return json(HEROES);
  if (path.endsWith("/players/42/peers")) return json(PEERS);
  if (path.endsWith("/players/42")) return json(PROFILE);
  if (path.endsWith("/heroes")) return json(CATALOG);
  if (path.endsWith("/search")) return json(SEARCH);
  if (path.endsWith("/matches/100")) return json(MATCH);
  return { status: 404, body: `unexpected ${path}` };
}

Deno.test("population records the live Dota 2 player count", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch((url) => {
    assertEquals(url.includes("key="), false);
    assertEquals(url.includes("api_key="), false);
    assertStringIncludes(url, "appid=570");
    return route(url);
  }, async () => {
    await methods.population.execute({}, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 1);
  assertEquals(written[0].specName, "population");
  assertEquals(written[0].name, "population-current");
  assertEquals(written[0].data.appId, 570);
  assertEquals(written[0].data.playerCount, 425425);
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

Deno.test("search stores the closest hits and skips rows without an account", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch((url) => {
    const parsed = new URL(url);
    assertEquals(parsed.searchParams.get("q"), "Arteezy");
    assertEquals(parsed.searchParams.get("api_key"), KEY);
    return route(url);
  }, async () => {
    await methods.search.execute({ query: "Arteezy", limit: 1 }, context);
  });
  const written = getWrittenResources();
  assertEquals(written.length, 2);
  assertEquals(written[0].name, "search-arteezy");
  assertEquals(written[0].data.count, 1);
  assertEquals(written[0].data.available, 2);
  assertEquals(written[0].data.truncated, true);
  assertEquals(written[1].name, "search-arteezy-42");
  assertEquals(written[1].data.accountId, ACCOUNT);
  assertEquals(written[1].data.steamId, STEAM);
  assertEquals(written[1].data.similarity, 1);
  assertEquals(written[1].data.personaName, "Arteezy");
  assertEquals(written[1].data.lastMatchAt, "2024-01-02T03:04:05.000Z");
});

Deno.test("stats computes rank, win rate, and averages", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return route(url);
  }, async () => {
    await methods.stats.execute({ player: ACCOUNT }, context);
  });
  const wl = seen.find((url) => url.includes("/wl"));
  if (!wl) throw new Error("missing win/loss request");
  const parsed = new URL(wl);
  assertEquals(parsed.searchParams.get("significant"), "1");
  assertEquals(parsed.searchParams.get("limit"), null);
  assertEquals(parsed.searchParams.get("api_key"), KEY);
  const profile = seen.find((url) =>
    new URL(url).pathname.endsWith("/players/42")
  );
  if (!profile) throw new Error("missing profile request");
  assertEquals(new URL(profile).searchParams.get("significant"), null);

  const written = getWrittenResources();
  assertEquals(written.length, 1);
  assertEquals(written[0].name, "stats-42");
  const data = written[0].data;
  assertEquals(data.accountId, ACCOUNT);
  assertEquals(data.steamId, STEAM);
  assertEquals(data.personaName, "Suma1L");
  assertEquals(data.proName, "SumaiL");
  assertEquals(data.country, "US");
  assertEquals(data.plus, true);
  assertEquals(data.rankTier, 75);
  assertEquals(data.rankName, "Divine 5");
  assertEquals(data.leaderboardRank, null);
  assertEquals(data.mmrEstimate, 4000);
  assertEquals(data.computedMmr, 4185.07);
  assertEquals(data.wins, 3);
  assertEquals(data.losses, 1);
  assertEquals(data.games, 4);
  assertEquals(data.winPercent, 75);
  assertEquals(data.averageKills, 5);
  assertEquals(data.averageDeaths, 2);
  assertEquals(data.averageAssists, 3);
  assertEquals(data.kda, 2.5);
  assertEquals(data.goldPerMin, 500);
  assertEquals(data.xpPerMin, 600);
  assertEquals(data.lastHits, 200);
  assertEquals(data.averageDurationSeconds, 2000);
  assertEquals(data.significant, true);
  assertEquals(data.opendotaUrl, "https://www.opendota.com/players/42");
  const totals = data.totals as { field: string }[];
  assertEquals(totals.some((row) => row.field === "kills"), true);
});

Deno.test("stats names Immortal from medal 8", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch((url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/players/42")) {
      return json({
        ...PROFILE,
        rank_tier: 80,
        leaderboard_rank: 12,
      });
    }
    return route(url);
  }, async () => {
    await methods.stats.execute({ player: ACCOUNT }, context);
  });
  const data = getWrittenResources()[0].data;
  assertEquals(data.rankTier, 80);
  assertEquals(data.rankName, "Immortal");
  assertEquals(data.leaderboardRank, 12);
});

Deno.test("stats accepts ids and profile URLs without a Steam lookup", async () => {
  const players = [
    ACCOUNT,
    STEAM,
    "https://www.opendota.com/players/42/matches",
    "https://www.dotabuff.com/players/42",
    `https://steamcommunity.com/profiles/${STEAM}`,
  ];
  for (const player of players) {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    const seen: string[] = [];
    await withFetch((url) => {
      seen.push(url);
      return route(url);
    }, async () => {
      await methods.stats.execute({ player }, context);
    });
    assertEquals(seen.some((url) => url.includes("ResolveVanityURL")), false);
    assertEquals(seen.some((url) => url.includes(`/players/${STEAM}`)), false);
    assertEquals(getWrittenResources()[0].name, "stats-42");
  }
});

Deno.test("stats resolves a Steam vanity when a Steam key is set", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return route(url);
  }, async () => {
    await methods.stats.execute({
      player: "https://steamcommunity.com/id/sumail",
    }, context);
  });
  const vanity = seen.find((url) => url.includes("ResolveVanityURL"));
  if (!vanity) throw new Error("missing vanity lookup");
  assertEquals(new URL(vanity).searchParams.get("vanityurl"), "sumail");
  assertEquals(getWrittenResources()[0].data.accountId, ACCOUNT);
});

Deno.test("stats refuses a vanity when no Steam key is configured", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  let calls = 0;
  await withFetch(() => {
    calls += 1;
    return json(PROFILE);
  }, async () => {
    await assertRejects(
      () => methods.stats.execute({ player: "sumail" }, context),
      Error,
      "steamApiKey",
    );
  });
  assertEquals(calls, 0);
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("stats rejects text that is not an id or vanity", async () => {
  const { context } = createModelTestContext({ globalArgs: GLOBAL });
  let calls = 0;
  await withFetch(() => {
    calls += 1;
    return json(PROFILE);
  }, async () => {
    await assertRejects(
      () => methods.stats.execute({ player: "nope!" }, context),
      Error,
      "permanent",
    );
  });
  assertEquals(calls, 0);
});

Deno.test("stats writes nothing when OpenDota has no profile", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch((url) => {
    if (new URL(url).pathname.endsWith("/players/42")) {
      return json({ profile: null });
    }
    return route(url);
  }, async () => {
    await assertRejects(
      () => methods.stats.execute({ player: ACCOUNT }, context),
      Error,
      "no profile",
    );
  });
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("stats redacts the API key and keeps a 429 retryable", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: GLOBAL,
  });
  await withFetch(() => ({
    status: 429,
    body: `slow down ${KEY} api_key=${KEY}`,
  }), async () => {
    const error = await assertRejects(
      () => methods.stats.execute({ player: ACCOUNT }, context),
      Error,
      "HTTP 429",
    );
    assertEquals(error.message.includes(KEY), false);
    assertStringIncludes(error.message, "[redacted]");
    assertStringIncludes(error.message, "transient");
  });
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("stats encodes a filtered window in the record name", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return route(url);
  }, async () => {
    await methods.stats.execute({
      player: ACCOUNT,
      date: 7,
      significant: false,
    }, context);
  });
  const wl = new URL(seen.find((url) => url.includes("/wl")) ?? "");
  assertEquals(wl.searchParams.get("date"), "7");
  assertEquals(wl.searchParams.get("significant"), "0");
  assertEquals(getWrittenResources()[0].name, "stats-42-d7-allmodes");
  assertEquals(getWrittenResources()[0].data.significant, false);
  assertEquals(getWrittenResources()[0].data.dateDays, 7);
});

Deno.test("matches stores the recent list with hero names and KDA", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return route(url);
  }, async () => {
    await methods.matches.execute({ player: ACCOUNT }, context);
  });
  assertEquals(seen.some((url) => url.includes("recentMatches")), true);
  assertEquals(seen.some((url) => url.includes("/players/42/matches")), false);
  const written = getWrittenResources();
  assertEquals(written[0].name, "matches-42");
  assertEquals(written[0].data.source, "recent");
  assertEquals(written[0].data.count, 1);
  assertEquals(written[0].data.truncated, false);
  assertEquals(written[0].data.significant, null);
  const game = written[1].data;
  assertEquals(written[1].name, "game-42-100");
  assertEquals(game.heroName, "Anti-Mage");
  assertEquals(game.team, "radiant");
  assertEquals(game.won, false);
  assertEquals(game.kda, 5);
  assertEquals(game.goldPerMin, 500);
  assertEquals(game.gameModeName, "All Draft");
  assertEquals(game.lobbyName, "Ranked");
  assertEquals(game.laneRoleName, "Mid lane");
  assertEquals(game.averageRankName, "Divine 5");
  assertEquals(game.startedAt, new Date(1700000000 * 1000).toISOString());
});

Deno.test("filtered matches read history and keep a separate name", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return route(url);
  }, async () => {
    await methods.matches.execute({ player: ACCOUNT, gameMode: 22 }, context);
  });
  const history = seen.find((url) => url.includes("/players/42/matches"));
  if (!history) throw new Error("missing match history");
  const parsed = new URL(history);
  assertEquals(parsed.searchParams.get("game_mode"), "22");
  assertEquals(parsed.searchParams.get("significant"), "1");
  assertEquals(parsed.searchParams.get("limit"), "20");
  assertEquals(seen.some((url) => url.includes("recentMatches")), false);
  assertEquals(getWrittenResources()[0].name, "matches-42-history-m22");
  assertEquals(getWrittenResources()[0].data.source, "history");
  const game = getWrittenResources()[1].data;
  assertEquals(getWrittenResources()[1].name, "game-42-history-m22-100");
  assertEquals(game.team, "dire");
  assertEquals(game.won, false);
  assertEquals(game.goldPerMin, null);
  assertEquals(game.heroName, "Anti-Mage");
});

Deno.test("a hero-catalog failure still stores the match", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch((url) => {
    if (new URL(url).pathname.endsWith("/heroes")) {
      return { status: 404, body: "missing" };
    }
    return route(url);
  }, async () => {
    await methods.matches.execute({ player: ACCOUNT }, context);
  });
  assertEquals(getWrittenResources()[1].data.heroName, null);
  assertEquals(getWrittenResources()[1].data.heroId, 1);
});

Deno.test("a transient hero-catalog failure stays retryable", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch((url) => {
    if (new URL(url).pathname.endsWith("/heroes")) {
      return { status: 503, body: "unavailable" };
    }
    return route(url);
  }, async () => {
    await assertRejects(
      () => methods.matches.execute({ player: ACCOUNT }, context),
      Error,
      "transient",
    );
  });
  assertEquals(getWrittenResources().length, 0);
});

Deno.test("heroes records win rate and the display name", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch((url) => route(url), async () => {
    await methods.heroes.execute({ player: ACCOUNT }, context);
  });
  const written = getWrittenResources();
  assertEquals(written[0].name, "heroes-42");
  assertEquals(written[0].data.count, 1);
  assertEquals(written[1].name, "hero-42-1");
  assertEquals(written[1].data.heroName, "Anti-Mage");
  assertEquals(written[1].data.games, 4);
  assertEquals(written[1].data.wins, 3);
  assertEquals(written[1].data.winPercent, 75);
  assertEquals(
    written[1].data.lastPlayedAt,
    new Date(1700000000 * 1000).toISOString(),
  );
});

Deno.test("peers records teammates and gold together", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  const seen: string[] = [];
  await withFetch((url) => {
    seen.push(url);
    return route(url);
  }, async () => {
    await methods.peers.execute({ player: ACCOUNT }, context);
  });
  const peers = new URL(seen.find((url) => url.includes("/peers")) ?? "");
  assertEquals(peers.searchParams.get("limit"), null);
  assertEquals(peers.searchParams.get("significant"), "1");
  const written = getWrittenResources();
  assertEquals(written[0].name, "peers-42");
  assertEquals(written[0].data.count, 1);
  assertEquals(written[0].data.truncated, false);
  assertEquals(written[1].name, "peer-42-7");
  assertEquals(written[1].data.peerAccountId, PEER);
  assertEquals(written[1].data.steamId, PEER_STEAM);
  assertEquals(written[1].data.personaName, "Cr1t-");
  assertEquals(written[1].data.winPercent, 75);
  assertEquals(written[1].data.withGoldPerMin, 500);
  assertEquals(written[1].data.withXpPerMin, 600);
});

Deno.test("peers keeps the 50 teammates with the most games", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  const rows = Array.from({ length: 60 }, (_, index) => ({
    account_id: index + 1,
    games: index + 1,
    win: 0,
    personaname: `p${index + 1}`,
  }));
  await withFetch(() => json(rows), async () => {
    await methods.peers.execute({ player: ACCOUNT }, context);
  });
  const written = getWrittenResources();
  assertEquals(written[0].data.count, 50);
  assertEquals(written[0].data.truncated, true);
  assertEquals(written.length, 51);
  assertEquals(written[1].data.peerAccountId, "60");
  assertEquals(written[1].data.games, 60);
  assertEquals(written[50].data.peerAccountId, "11");
});

Deno.test("match stores both teams and an anonymous player", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: PUBLIC,
  });
  await withFetch((url) => route(url), async () => {
    await methods.match.execute({ matchId: 100 }, context);
  });
  const written = getWrittenResources();
  assertEquals(written[0].name, "match-100");
  assertEquals(written[0].data.radiantWin, false);
  assertEquals(written[0].data.radiantScore, 10);
  assertEquals(written[0].data.direScore, 20);
  assertEquals(written[0].data.playerCount, 2);
  assertEquals(written[0].data.truncated, false);
  assertEquals(written[0].data.gameModeName, "All Draft");
  assertEquals(
    written[0].data.opendotaUrl,
    "https://www.opendota.com/matches/100",
  );
  assertEquals(written[1].name, "line-100-0");
  assertEquals(written[1].data.team, "radiant");
  assertEquals(written[1].data.won, false);
  assertEquals(written[1].data.heroName, "Anti-Mage");
  assertEquals(written[1].data.accountId, ACCOUNT);
  assertEquals(written[1].data.kda, 2);
  assertEquals(written[2].name, "line-100-128");
  assertEquals(written[2].data.team, "dire");
  assertEquals(written[2].data.won, true);
  assertEquals(written[2].data.accountId, null);
  assertEquals(written[2].data.steamId, null);
  assertEquals(written[2].data.heroName, null);
  assertEquals(written[2].data.kda, 5);
});
