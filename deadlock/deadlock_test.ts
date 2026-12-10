/**
 * Unit tests for `@jamesakeech/deadlock`. HTTP is mocked.
 *
 * @module
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1.0.19";

import {
  acceptedGameModeIds,
  DeadlockError,
  gameModeLabel,
  kda,
  matchModeLabel,
  model,
  outcomeLabel,
  rankLabel,
  resourceSchemas,
  winRate,
} from "./deadlock.ts";

type Call = { url: string; apiKey: string | null };

const secret = "deadlock-test-key";

function heroBody() {
  return {
    id: 3,
    class_name: "hero_ghost",
    name: "Lady Geist",
    hero_type: "mystic",
    description: { role: "Drains the room" },
    player_selectable: true,
    disabled: false,
    in_development: false,
    tags: ["Spirit"],
  };
}

function profileBody(accountId = 42) {
  return {
    account_id: accountId,
    personaname: "Ace",
    profileurl: "https://steamcommunity.com/profiles/42",
    avatar: "https://example.test/a.jpg",
    avatarmedium: "https://example.test/m.jpg",
    avatarfull: "https://example.test/f.jpg",
    countrycode: "AU",
    realname: null,
    last_updated: "2026-12-06T05:28:53Z",
    friends: [{ account_id: 99, friend_since: "2026-12-01T00:00:00Z" }],
    matches_played_last_30d: 12,
    last_team_avg_badge: 66,
  };
}

function heroStatBody() {
  return {
    account_id: 42,
    hero_id: 3,
    matches_played: 10,
    last_played: 1_700_000_000,
    time_played: 1000,
    wins: 6,
    ending_level: 20.5,
    kills: 30,
    deaths: 10,
    assists: 40,
    total_player_damage: 100,
    total_player_damage_taken: 80,
    total_boss_damage: 5,
    total_creep_damage: 6,
    total_neutral_damage: 7,
    denies_per_match: 1.5,
    kills_per_min: 1,
    deaths_per_min: 0.5,
    assists_per_min: 2,
    denies_per_min: 0.2,
    networth_per_min: 400,
    last_hits_per_min: 5,
    damage_per_min: 10,
    damage_per_soul: 0.4,
    damage_mitigated_per_min: 3,
    damage_taken_per_min: 8,
    damage_taken_per_soul: 0.3,
    creeps_per_min: 4,
    obj_damage_per_min: 2,
    obj_damage_per_soul: 0.1,
    accuracy: 0.5,
    crit_shot_rate: 0.1,
    mvp_rank_counts: [2, 1],
    mvp_rated_matches: 10,
    matches: [11, 12, 13],
  };
}

function matchBody(over: Record<string, unknown> = {}) {
  return {
    account_id: 42,
    match_id: 500,
    hero_id: 3,
    hero_level: 20,
    start_time: 1_700_000_100,
    game_mode: 1,
    match_mode: 4,
    player_team: 1,
    player_kills: 8,
    player_deaths: 2,
    player_assists: 6,
    denies: 3,
    net_worth: 30000,
    last_hits: 100,
    match_duration_s: 1800,
    match_result: 1,
    player_match_outcome: 1,
    ranked_display_badge: 66,
    ranked_delta: 40,
    ranked_calibration_match: 0,
    ranked_used_demotion_protection: false,
    low_pri_pool: false,
    brawl_score_team0: null,
    brawl_score_team1: null,
    ...over,
  };
}

function gameStatsBody() {
  return {
    bucket: 0,
    total_matches: 100,
    total_players: 40,
    avg_duration_s: 2000,
    avg_kills: 6,
    avg_deaths: 6,
    avg_assists: 10,
    avg_kd_ratio: 1.5,
    avg_net_worth: 30000,
    avg_last_hits: 120,
    avg_denies: 3,
    avg_player_damage: 20000,
    avg_player_damage_taken: 19000,
    avg_boss_damage: 4000,
    avg_accuracy: 0.5,
    avg_ending_level: 22,
    avg_creep_kills: 80,
    avg_neutral_kills: 20,
    abandon_rate: 0.02,
    mid_boss_kill_rate: 0.9,
    team0_wins: 51,
    team1_wins: 49,
  };
}

function install(
  handler: (call: Call, attempt: number) => { status: number; body: unknown; retryAfter?: string },
) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  const attempts = new Map<string, number>();
  globalThis.fetch = (url, init) => {
    const href = String(url);
    const attempt = attempts.get(href) ?? 0;
    attempts.set(href, attempt + 1);
    const call = {
      url: href,
      apiKey: new Headers(init?.headers).get("x-api-key"),
    };
    calls.push(call);
    const result = handler(call, attempt);
    const headers = new Headers({ "content-type": "application/json" });
    if (result.retryAfter !== undefined) headers.set("retry-after", result.retryAfter);
    const payload = result.body === undefined || result.body === null
      ? ""
      : typeof result.body === "string"
      ? result.body
      : JSON.stringify(result.body);
    return Promise.resolve(new Response(payload, { status: result.status, headers }));
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

type Written = { spec: string; name: string; data: Record<string, unknown> };

function context(extra: Record<string, unknown> = {}) {
  const written: Written[] = [];
  const deleted: string[] = [];
  return {
    written,
    deleted,
    value: {
      globalArgs: {
        baseUrl: "https://deadlock.example.test/",
        userAgent: "deadlock-test",
        requestSpacingMs: 0,
        apiKey: "",
      },
      definition: { name: "deadlock" },
      writeResource: (spec: string, name: string, data: Record<string, unknown>) => {
        written.push({ spec, name, data });
        return Promise.resolve({ name });
      },
      deleteResource: (name: string) => {
        deleted.push(name);
        return Promise.resolve();
      },
      logger: { info() {}, warning() {} },
      ...extra,
    },
  };
}

function expectSchema(written: Written[]) {
  for (const row of written) {
    const schema = resourceSchemas[row.spec as keyof typeof resourceSchemas];
    assert(schema, `unknown spec ${row.spec}`);
    schema.parse(row.data);
  }
}

Deno.test("rank and mode labels follow the live enums", () => {
  assertEquals(rankLabel(6, 6, "Ritualist"), "Ritualist VI");
  assertEquals(rankLabel(0, 0, "Obscurus"), "Obscurus");
  assertEquals(rankLabel(4, 0, "Sentinel"), "Sentinel");
  assertEquals(gameModeLabel(4), "Street Brawl");
  assertEquals(matchModeLabel(4), "Ranked");
  assertEquals(outcomeLabel(1), "Win");
  assertEquals([...acceptedGameModeIds("normal,street_brawl")], [1, 4]);
  assertEquals(winRate(0, 0), null);
  assertEquals(kda(3, 0, 1, 1), 4);
});

Deno.test("heroes stores the catalog fields and asks for active heroes", async () => {
  const http = install(() => ({ status: 200, body: [heroBody()] }));
  const ctx = context();
  try {
    await model.methods.heroes.execute({ onlyActive: true }, ctx.value);
    assertEquals(ctx.written.length, 1);
    assertEquals(ctx.written[0].name, "hero-3");
    assertEquals(ctx.written[0].data.name, "Lady Geist");
    assertEquals(ctx.written[0].data.role, "Drains the room");
    assertEquals(ctx.written[0].data.tags, ["Spirit"]);
    assertEquals(new URL(http.calls[0].url).searchParams.get("only_active"), "true");
    expectSchema(ctx.written);
  } finally {
    http.restore();
  }
});

Deno.test("lookup by name stores profiles without friends and reports a cut search", async () => {
  const http = install(() => ({
    status: 200,
    body: [profileBody(1), profileBody(2)],
  }));
  const ctx = context();
  try {
    await model.methods.lookup.execute({ query: "Ace", limit: 1 }, ctx.value);
    const players = ctx.written.filter((row) => row.spec === "player");
    assertEquals(players.length, 1);
    assertEquals(players[0].data.personaName, "Ace");
    assertEquals(players[0].data.avatarUrl, "https://example.test/f.jpg");
    assertEquals("friends" in players[0].data, false);
    const search = ctx.written.find((row) => row.spec === "search");
    assertEquals(search?.data.truncated, true);
    assertEquals(search?.data.recorded, 1);
    assertEquals(search?.data.kind, "query");
    const params = new URL(http.calls[0].url).searchParams;
    assertEquals(params.get("search_query"), "Ace");
    assertEquals(params.get("limit"), "2");
    expectSchema(ctx.written);
  } finally {
    http.restore();
  }
});

Deno.test("lookup rejects a name and an account id together", async () => {
  const ctx = context();
  const error = await assertRejects(() =>
    model.methods.lookup.execute({ query: "Ace", accountId: 42 }, ctx.value)
  );
  assert(error instanceof DeadlockError);
  assertStringIncludes(error.message, "not both");
});

Deno.test("sync rolls up hero stats, caps matches, and drops stale rows", async () => {
  const http = install((call) => {
    const path = new URL(call.url).pathname;
    if (path === "/v1/assets/heroes") return { status: 200, body: [heroBody()] };
    if (path === "/v1/assets/ranks") {
      return { status: 200, body: [{ tier: 6, name: "Ritualist", color: "#fff", images: { large: "https://example.test/r.png" } }] };
    }
    if (path === "/v1/players/steam") return { status: 200, body: [profileBody()] };
    if (path === "/v1/players/hero-stats") return { status: 200, body: [heroStatBody()] };
    if (path === "/v1/players/42/rank") {
      return {
        status: 200,
        body: {
          badge: 66,
          rank: 6,
          subrank: 6,
          last_match: { match_id: 900, start_time: 1_700_000_050 },
        },
      };
    }
    if (path === "/v1/players/42/match-history") {
      return {
        status: 200,
        body: [
          matchBody({ match_id: 500, start_time: 1_700_000_100 }),
          matchBody({ match_id: 400, start_time: 1_700_000_000, match_mode: 1 }),
          matchBody({ match_id: 300, start_time: 1_700_000_200, game_mode: 4 }),
        ],
      };
    }
    return { status: 500, body: { error: "unexpected" } };
  });
  const ctx = context({
    readModelData: (modelName: string, spec: string) => {
      assertEquals(modelName, "deadlock");
      if (spec === "heroStat") {
        return Promise.resolve([
          { name: "hero-stat-42-3", specName: "heroStat" },
          { name: "hero-stat-42-99", specName: "heroStat" },
          { name: "hero-stat-7-99", specName: "heroStat" },
        ]);
      }
      if (spec === "match") {
        return Promise.resolve([
          { name: "match-42-500", specName: "match" },
          { name: "match-42-1", specName: "match" },
          { name: "match-7-1", specName: "match" },
        ]);
      }
      return Promise.resolve([]);
    },
  });
  try {
    await model.methods.sync.execute({ accountId: 42, matchLimit: 1 }, ctx.value);
    const stats = ctx.written.find((row) => row.spec === "playerStats");
    assertEquals(stats?.data.rankLabel, "Ritualist VI");
    assertEquals(stats?.data.personaName, "Ace");
    assertEquals(stats?.data.matchesPlayed, 10);
    assertEquals(stats?.data.wins, 6);
    assertEquals(stats?.data.losses, 4);
    assertEquals(stats?.data.kills, 30);
    assertEquals(stats?.data.matchesAvailable, 2);
    assertEquals(stats?.data.matchesRecorded, 1);
    assertEquals(stats?.data.matchesTruncated, true);
    assertEquals(stats?.data.gameMode, "normal");
    assertEquals(stats?.data.matchMode, "ranked,unranked");
    const hero = ctx.written.find((row) => row.spec === "heroStat");
    assertEquals(hero?.name, "hero-stat-42-3");
    assertEquals(hero?.data.heroName, "Lady Geist");
    assertEquals(hero?.data.mvpFirst, 2);
    assertEquals(hero?.data.mvpThird, 0);
    assertEquals("matches" in (hero?.data ?? {}), false);
    const matches = ctx.written.filter((row) => row.spec === "match");
    assertEquals(matches.map((row) => row.name), ["match-42-500"]);
    assertEquals(matches[0].data.outcomeLabel, "Win");
    assertEquals(matches[0].data.gameModeLabel, "Normal");
    assertEquals(matches[0].data.matchModeLabel, "Ranked");
    const player = ctx.written.find((row) => row.spec === "player");
    assertEquals("friends" in (player?.data ?? {}), false);
    assertEquals(ctx.deleted, ["hero-stat-42-99", "match-42-1"]);
    const heroUrl = http.calls.find((call) => call.url.includes("/hero-stats"));
    const params = new URL(heroUrl?.url ?? "").searchParams;
    assertEquals(params.get("game_mode"), "normal");
    assertEquals(params.get("match_mode"), "ranked,unranked");
    expectSchema(ctx.written);
  } finally {
    http.restore();
  }
});

Deno.test("leaderboard keeps the requested prefix and names heroes", async () => {
  const http = install((call) => {
    const path = new URL(call.url).pathname;
    if (path === "/v1/assets/heroes") return { status: 200, body: [heroBody()] };
    return {
      status: 200,
      body: {
        entries: [
          { account_name: "a", possible_account_ids: [1, 2], rank: 1, top_hero_ids: [3] },
          { account_name: "b", possible_account_ids: [3], rank: 2, top_hero_ids: [] },
          { account_name: "c", possible_account_ids: [4], rank: 3, top_hero_ids: [9] },
        ],
      },
    };
  });
  const ctx = context();
  try {
    await model.methods.leaderboard.execute({ region: "Oceania", limit: 2 }, ctx.value);
    const summary = ctx.written.find((row) => row.spec === "leaderboard");
    assertEquals(summary?.data.recorded, 2);
    assertEquals(summary?.data.truncated, true);
    const standings = ctx.written.filter((row) => row.spec === "standing");
    assertEquals(standings.map((row) => row.name), [
      "standing-Oceania-all-0",
      "standing-Oceania-all-1",
    ]);
    assertEquals(standings[0].data.topHeroNames, ["Lady Geist"]);
    assertEquals(standings[0].data.possibleAccountIds, [1, 2]);
    assertEquals(new URL(http.calls[1].url).pathname, "/v1/leaderboard/Oceania");
    expectSchema(ctx.written);
  } finally {
    http.restore();
  }
});

Deno.test("gameStats stores population averages and per-hero win rate", async () => {
  const http = install((call) => {
    const path = new URL(call.url).pathname;
    if (path === "/v1/assets/heroes") return { status: 200, body: [heroBody()] };
    if (path === "/v1/analytics/game-stats") return { status: 200, body: [gameStatsBody()] };
    if (path === "/v1/analytics/hero-stats") {
      return {
        status: 200,
        body: [{
          hero_id: 3,
          bucket: 0,
          wins: 3,
          losses: 1,
          matches: 4,
          total_kills: 10,
          total_deaths: 8,
          total_assists: 12,
          total_net_worth: 1000,
          total_last_hits: 40,
          total_denies: 2,
          total_player_damage: 50,
          total_player_damage_taken: 40,
        }],
      };
    }
    return { status: 500, body: { error: "unexpected" } };
  });
  const ctx = context();
  try {
    await model.methods.gameStats.execute({}, ctx.value);
    const game = ctx.written.find((row) => row.spec === "gameStats");
    assertEquals(game?.name, "game-normal-ranked-unranked-0");
    assertEquals(game?.data.totalMatches, 100);
    assertEquals(game?.data.minUnixTimestamp, null);
    const meta = ctx.written.find((row) => row.spec === "heroMeta");
    assertEquals(meta?.data.heroName, "Lady Geist");
    assertEquals(meta?.data.winRate, 0.75);
    expectSchema(ctx.written);
  } finally {
    http.restore();
  }
});

Deno.test("errors hide the API key and retry a short 503 once", async () => {
  const http = install((call, attempt) => {
    if (attempt === 0) {
      return { status: 503, body: `busy ${secret}`, retryAfter: "0" };
    }
    return { status: 200, body: [heroBody()] };
  });
  const ctx = context();
  ctx.value.globalArgs.apiKey = secret;
  try {
    await model.methods.heroes.execute({}, ctx.value);
    assertEquals(http.calls.length, 2);
    assertEquals(http.calls[0].apiKey, secret);
    assertEquals(ctx.written.length, 1);
  } finally {
    http.restore();
  }

  const failing = install(() => ({ status: 404, body: `missing ${secret}` }));
  const failCtx = context();
  failCtx.value.globalArgs.apiKey = secret;
  try {
    const error = await assertRejects(() => model.methods.heroes.execute({}, failCtx.value));
    assert(error instanceof DeadlockError);
    assertStringIncludes(error.message, "404");
    assertStringIncludes(error.message, "/v1/assets/heroes");
    assertEquals(error.message.includes(secret), false);
    assertStringIncludes(error.message, "[REDACTED]");
  } finally {
    failing.restore();
  }
});
