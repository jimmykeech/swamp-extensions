/**
 * Shared unit cases for a Dawn of War leaderboard behavior.
 *
 * Each package calls `registerLeaderboardTests` with its model and Relic
 * title. Fetch is stubbed. This file is copied by scripts/dawn-of-war/render.py.
 *
 * @module
 */
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { assertEquals, assertRejects } from "@std/assert";

const GLOBAL = {
  baseUrl: "https://dow-api.reliclink.com",
  userAgent: "test-agent",
  requestSpacingMs: 0,
};

const LAST_MATCH = 1_700_000_000;

type RouteResult = { status?: number; body?: string };

type Written = {
  specName: string;
  name: string;
  data: Record<string, unknown>;
};

type Method = {
  // deno-lint-ignore no-explicit-any
  execute: (args: any, ctx: any) => Promise<unknown>;
};

function catalog(title: string): string {
  return JSON.stringify({
    result: { code: 0, message: "SUCCESS" },
    leaderboards: [
      { id: 0, name: "Custom", isranked: 0 },
      { id: 1, name: "1v1_example", isranked: 1 },
    ],
    title,
  });
}

function page(options: {
  rankTotal: number;
  start: number;
  rows: Array<{ id: number; rank: number; rating?: number }>;
}): string {
  return JSON.stringify({
    result: { code: 0, message: "SUCCESS" },
    rankTotal: options.rankTotal,
    statGroups: options.rows.map((row) => ({
      id: row.id,
      members: [{
        profile_id: row.id,
        alias: `Player ${row.rank}`,
        name: `player-${row.rank}`,
        country: "us",
        level: 2,
        xp: 10,
      }],
    })),
    leaderboardStats: options.rows.map((row) => ({
      statgroup_id: row.id,
      rank: row.rank,
      wins: 3,
      losses: 1,
      streak: 2,
      drops: 0,
      disputes: 0,
      highestrank: 1,
      highestranklevel: 1,
      ranklevel: 4,
      lastmatchdate: LAST_MATCH,
      ...(row.rating === undefined
        ? {}
        : { rating: row.rating, highestrating: row.rating }),
    })),
  });
}

let fetchTail = Promise.resolve();

/** Serialize fetch stubs so parallel Deno tests do not clobber each other. */
function withFetch(
  route: (url: string) => RouteResult,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = fetchTail;
  let release: () => void = () => {};
  fetchTail = new Promise((resolve) => {
    release = resolve;
  });
  return previous.then(async () => {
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
      release();
    }
  });
}

function titleOf(url: string): string | null {
  return new URL(url).searchParams.get("title");
}

/** Register the leaderboard behavior's success and failure cases. */
export function registerLeaderboardTests(
  // The generated model type is stricter than this test double.
  // deno-lint-ignore no-explicit-any
  model: any,
  title: string,
): void {
  const boards = model.methods.boards as Method;
  const sync = model.methods.sync as Method;

  Deno.test(`${title} boards: stores each ladder under board-<id>`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    await withFetch(() => ({ body: catalog(title) }), async () => {
      await boards.execute({}, context);
    });
    const written = getWrittenResources() as Written[];
    assertEquals(written.map((item) => item.name), ["board-0", "board-1"]);
    assertEquals(written[0].specName, "board");
    assertEquals(written[0].data.title, title);
    assertEquals(written[0].data.ranked, false);
    assertEquals(written[1].data.ranked, true);
    assertEquals(written[1].data.name, "1v1_example");
  });

  Deno.test(`${title} sync: joins a row and leaves rating null when absent`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    const urls: string[] = [];
    await withFetch((url) => {
      urls.push(url);
      if (url.includes("getAvailableLeaderboards")) {
        return { body: catalog(title) };
      }
      return {
        body: page({ rankTotal: 1, start: 1, rows: [{ id: 501, rank: 1 }] }),
      };
    }, async () => {
      await sync.execute(
        { leaderboardId: 1, limit: 10, pageSize: 10 },
        context,
      );
    });
    assertEquals(urls.every((url) => titleOf(url) === title), true);
    const written = getWrittenResources() as Written[];
    assertEquals(written.map((item) => item.specName), ["ladder", "standing"]);
    assertEquals(written[0].name, "ladder-1");
    assertEquals(written[0].data.rankTotal, 1);
    assertEquals(written[0].data.recorded, 1);
    assertEquals(written[0].data.truncated, false);
    assertEquals(written[1].name, "s-1-501");
    assertEquals(written[1].data.rank, 1);
    assertEquals(written[1].data.rating, null);
    assertEquals(written[1].data.highestRating, null);
    assertEquals(written[1].data.wins, 3);
    assertEquals(
      written[1].data.lastMatchAt,
      new Date(LAST_MATCH * 1000).toISOString(),
    );
    const members = written[1].data.members as Array<Record<string, unknown>>;
    assertEquals(members[0].alias, "Player 1");
    assertEquals(members[0].profileId, 501);
  });

  Deno.test(`${title} sync: keeps a rating and pages until the limit`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    const starts: string[] = [];
    await withFetch((url) => {
      if (url.includes("getAvailableLeaderboards")) {
        return { body: catalog(title) };
      }
      const start = new URL(url).searchParams.get("start");
      starts.push(start ?? "");
      const rank = Number(start);
      return {
        body: page({
          rankTotal: 3,
          start: rank,
          rows: [{ id: 600 + rank, rank, rating: 1500 + rank }],
        }),
      };
    }, async () => {
      await sync.execute({ leaderboardId: 1, limit: 2, pageSize: 1 }, context);
    });
    assertEquals(starts, ["1", "2"]);
    const written = getWrittenResources() as Written[];
    assertEquals(written[0].data.truncated, true);
    assertEquals(written[0].data.recorded, 2);
    assertEquals(written[1].data.rating, 1501);
    assertEquals(written[2].data.rating, 1502);
    assertEquals(written[2].name, "s-1-602");
  });

  Deno.test(`${title} sync: an empty ladder stores only the summary`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    await withFetch((url) => {
      if (url.includes("getAvailableLeaderboards")) {
        return { body: catalog(title) };
      }
      return {
        body: JSON.stringify({
          result: { code: 0, message: "SUCCESS" },
          rankTotal: 0,
          statGroups: [],
          leaderboardStats: [],
        }),
      };
    }, async () => {
      await sync.execute(
        { leaderboardId: 1, limit: 10, pageSize: 10 },
        context,
      );
    });
    const written = getWrittenResources() as Written[];
    assertEquals(written.length, 1);
    assertEquals(written[0].specName, "ladder");
    assertEquals(written[0].data.rankTotal, 0);
    assertEquals(written[0].data.truncated, false);
  });

  Deno.test(`${title} sync: unknown board writes nothing`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    await withFetch(() => ({ body: catalog(title) }), async () => {
      await assertRejects(
        () =>
          sync.execute({ leaderboardId: 99, limit: 10, pageSize: 10 }, context),
        Error,
        "not a " + title + " board",
      );
    });
    assertEquals((getWrittenResources() as Written[]).length, 0);
  });

  Deno.test(`${title} sync: HTTP 404 writes nothing`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    await withFetch(() => ({ status: 404, body: "missing" }), async () => {
      await assertRejects(
        () =>
          sync.execute({ leaderboardId: 1, limit: 10, pageSize: 10 }, context),
        Error,
        "HTTP 404",
      );
    });
    assertEquals((getWrittenResources() as Written[]).length, 0);
  });

  Deno.test(`${title} boards: a Relic error code writes nothing`, async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: GLOBAL,
    });
    await withFetch(() => ({
      body: JSON.stringify({ result: { code: 3, message: "NO_TITLE" } }),
    }), async () => {
      await assertRejects(
        () => boards.execute({}, context),
        Error,
        "code 3",
      );
    });
    assertEquals((getWrittenResources() as Written[]).length, 0);
  });

  Deno.test(`${model.type} is the ${title} package`, () => {
    assertEquals(model.type, `@jamesakeech/${packageSlug(title)}`);
  });
}

function packageSlug(title: string): string {
  switch (title) {
    case "dow1":
      return "dawn-of-war";
    case "dow1wa":
      return "dawn-of-war-winter-assault";
    case "dow1dc":
      return "dawn-of-war-dark-crusade";
    case "dow1ss":
      return "dawn-of-war-soulstorm";
    case "dow1-de":
      return "dawn-of-war-definitive-edition";
    case "dow2":
      return "dawn-of-war-2";
    case "dow2cr":
      return "dawn-of-war-2-chaos-rising";
    case "dow2r":
      return "dawn-of-war-2-retribution";
    default:
      return title;
  }
}
