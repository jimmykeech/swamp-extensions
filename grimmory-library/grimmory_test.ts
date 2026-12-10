import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { grimmoryProbe, grimmorySend, redact } from "./client.ts";
import {
  addedBefore,
  bookPage,
  bookRecord,
  nextCursor,
  progressOf,
} from "./records.ts";
import { model } from "./grimmory.ts";

const password = "grimmory-test-password";
const token = "grimmory-test-token";

type Call = {
  url: string;
  method: string;
  body: unknown;
  authorization: string | null;
};

function install(handler: (call: Call) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const call = {
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
      authorization: new Headers(init?.headers).get("Authorization"),
    };
    calls.push(call);
    const result = handler(call);
    const payload = result.body === undefined || result.body === null
      ? null
      : JSON.stringify(result.body);
    return Promise.resolve(
      new Response(payload, { status: result.status }),
    );
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function context() {
  const written: Array<
    { spec: string; name: string; data: Record<string, unknown> }
  > = [];
  return {
    written,
    value: {
      globalArgs: {
        baseUrl: "https://grimmory.example.test/",
        username: "reader",
        password,
      },
      logger: { info() {} },
      writeResource: (
        spec: string,
        name: string,
        data: Record<string, unknown>,
      ) => {
        written.push({ spec, name, data });
        return Promise.resolve({ name });
      },
    },
  };
}

function login(call: Call): { status: number; body: unknown } | null {
  if (call.url.endsWith("/api/v1/auth/login") && call.method === "POST") {
    return { status: 200, body: { accessToken: token } };
  }
  return null;
}

const sampleBook = {
  id: 12,
  libraryId: 1,
  libraryName: "E Books",
  addedOn: "2026-12-08T01:00:00Z",
  lastReadTime: "2026-12-07T12:00:00Z",
  readStatus: "READING",
  personalRating: 4,
  primaryFile: { bookType: "EPUB", fileName: "east-of-eden.epub" },
  metadata: {
    title: "East of Eden",
    authors: ["John Steinbeck"],
    categories: ["Fiction"],
    tags: ["classic"],
    seriesName: "",
    pageCount: 600,
  },
  epubProgress: { percentage: 42.5 },
  koreaderProgress: { percentage: 10 },
  shelves: [{ id: 3, name: "Favorites" }],
};

Deno.test("redact removes the password and collapses whitespace", () => {
  assertEquals(
    redact(`no ${password}\nplease`, [password]),
    "no [REDACTED] please",
  );
});

Deno.test("login failure hides the password", async () => {
  const http = install((call) => {
    if (call.url.endsWith("/api/v1/auth/login")) {
      return { status: 401, body: { error: `bad ${password}` } };
    }
    return { status: 500, body: { error: "unexpected" } };
  });
  try {
    const error = await assertRejects(() =>
      grimmorySend(
        {
          baseUrl: "https://grimmory.example.test",
          username: "reader",
          password,
        },
        { method: "GET", path: "/api/v1/libraries" },
      )
    );
    assert(error instanceof Error);
    assertStringIncludes(error.message, "failed (401)");
    assertEquals(error.message.includes(password), false);
    assertEquals(http.calls[0].body, { username: "reader", password });
    assertEquals(http.calls[0].authorization, null);
  } finally {
    http.restore();
  }
});

Deno.test("a 401 retries once with a new token", async () => {
  let libraries = 0;
  const http = install((call) => {
    const session = login(call);
    if (session) return session;
    if (call.url.endsWith("/api/v1/libraries")) {
      libraries += 1;
      if (libraries === 1) return { status: 401, body: { error: token } };
      return { status: 200, body: [{ id: 1, name: "E Books", watch: true }] };
    }
    return { status: 500, body: { error: "unexpected" } };
  });
  try {
    const result = await grimmorySend(
      {
        baseUrl: "https://grimmory.example.test",
        username: "reader",
        password,
      },
      { method: "GET", path: "/api/v1/libraries" },
    );
    assertEquals(result.status, 200);
    assertEquals(http.calls.filter((call) => call.method === "POST").length, 2);
    assertEquals(http.calls.at(-1)?.authorization, `Bearer ${token}`);
    const failure = await grimmoryProbe({
      baseUrl: "https://grimmory.example.test",
      username: "reader",
      password,
      token,
    });
    assertEquals(failure, null);
  } finally {
    http.restore();
  }
});

Deno.test("book records keep the highest progress percent", () => {
  const book = bookRecord(sampleBook);
  assert(book);
  assertEquals(book.title, "East of Eden");
  assertEquals(book.progressPercent, 42.5);
  assertEquals(book.progressSource, "epub");
  assertEquals(book.authors, ["John Steinbeck"]);
  assertEquals(book.shelves, [{ id: 3, name: "Favorites" }]);
  assertEquals(
    progressOf({ koboProgress: { percentage: 80 }, pdfProgress: { percentage: 20 } }),
    { percent: 80, source: "kobo" },
  );
});

Deno.test("next cursor accepts a string or an array relation", () => {
  assertEquals(
    nextCursor([{ rel: "next", href: "/api/v1/books/page?cursor=abc" }]),
    "abc",
  );
  assertEquals(
    nextCursor([{ rel: ["next"], href: "https://grimmory.example.test/api/v1/books/page?cursor=def" }]),
    "def",
  );
  assertEquals(nextCursor([{ rel: "self", href: "/api/v1/books/page" }]), "");
});

Deno.test("addedBefore compares instants and ignores a blank timestamp", () => {
  assertEquals(
    addedBefore("2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z"),
    true,
  );
  assertEquals(
    addedBefore("2026-12-08T00:00:00Z", "2026-12-01T00:00:00Z"),
    false,
  );
  assertEquals(addedBefore("", "2026-12-08T00:00:00Z"), false);
});

Deno.test("searchBooks stores one book resource and the page cursor", async () => {
  const http = install((call) => {
    const session = login(call);
    if (session) return session;
    const url = new URL(call.url);
    assertEquals(url.searchParams.get("query"), "eden");
    assertEquals(url.searchParams.getAll("facet"), ["genre:Fiction"]);
    assertEquals(url.searchParams.get("size"), "50");
    return {
      status: 200,
      body: {
        content: [sampleBook, { title: "missing id" }],
        page: { totalElements: 74 },
        links: [{ rel: "next", href: "/api/v1/books/page?cursor=page-2" }],
      },
    };
  });
  const ctx = context();
  try {
    const result = await model.methods.searchBooks.execute(
      { query: "eden", facets: ["genre:Fiction"] },
      ctx.value,
    );
    assertEquals(result.dataHandles.map((handle) => handle.name), [
      "book-12",
      "books-page",
    ]);
    assertEquals(ctx.written[1].data.nextCursor, "page-2");
    assertEquals(ctx.written[1].data.total, 74);
    assertEquals(bookPage({ content: [] }).books, []);
  } finally {
    http.restore();
  }
});

Deno.test("listNewBooks stops at the first book older than since", async () => {
  const http = install((call) => {
    const session = login(call);
    if (session) return session;
    const url = new URL(call.url);
    assertEquals(url.searchParams.get("sort"), "-addedOn");
    assertEquals(url.searchParams.get("cursor"), null);
    return {
      status: 200,
      body: {
        content: [
          { ...sampleBook, id: 2, addedOn: "2026-12-08T03:00:00Z" },
          { ...sampleBook, id: 1, addedOn: "2026-12-01T00:00:00Z" },
        ],
        page: { totalElements: 74 },
        links: [{ rel: "next", href: "/api/v1/books/page?cursor=older" }],
      },
    };
  });
  const ctx = context();
  try {
    await model.methods.listNewBooks.execute(
      { since: "2026-12-04T00:00:00Z", size: 20, maxPages: 5 },
      ctx.value,
    );
    assertEquals(
      ctx.written.filter((row) => row.spec === "book").map((row) => row.name),
      ["book-2"],
    );
    assertEquals(ctx.written.at(-1)?.data.truncated, false);
    assertEquals(ctx.written.at(-1)?.data.nextCursor, "");
    assertEquals(http.calls.filter((call) => call.method === "GET").length, 1);
  } finally {
    http.restore();
  }
});

Deno.test("listProgress filters a page by status and minimum percent", async () => {
  const http = install((call) => {
    const session = login(call);
    if (session) return session;
    const url = new URL(call.url);
    assertEquals(url.searchParams.get("facet"), "read_status:READING");
    assertEquals(url.searchParams.get("sort"), "-lastReadTime");
    return {
      status: 200,
      body: {
        content: [
          sampleBook,
          {
            ...sampleBook,
            id: 13,
            epubProgress: { percentage: 1 },
            koreaderProgress: null,
          },
        ],
        page: { totalElements: 2 },
        links: [],
      },
    };
  });
  const ctx = context();
  try {
    await model.methods.listProgress.execute(
      { status: "READING", minPercent: 10 },
      ctx.value,
    );
    assertEquals(
      ctx.written.filter((row) => row.spec === "book").map((row) => row.data.id),
      [12],
    );
  } finally {
    http.restore();
  }
});

Deno.test("createShelf returns an existing name without posting", async () => {
  const http = install((call) => {
    const session = login(call);
    if (session) return session;
    if (call.method === "POST") return { status: 500, body: { error: "posted" } };
    return {
      status: 200,
      body: [{ id: 3, name: "Favorites", icon: "heart", publicShelf: false, bookCount: 5 }],
    };
  });
  const ctx = context();
  try {
    const result = await model.methods.createShelf.execute(
      { name: " favorites " },
      ctx.value,
    );
    assertEquals(result.dataHandles[0].name, "shelf-3");
    assertEquals(http.calls.some((call) => call.method === "POST" && call.url.includes("/shelves") && !call.url.endsWith("/login")), false);
  } finally {
    http.restore();
  }
});

Deno.test("assignBooks posts shelf sets and stores the returned books", async () => {
  const http = install((call) => {
    const session = login(call);
    if (session) return session;
    assertEquals(call.body, {
      bookIds: [12],
      shelvesToAssign: [3],
      shelvesToUnassign: [],
    });
    return {
      status: 200,
      body: [{ ...sampleBook, shelves: [{ id: 3, name: "Favorites" }] }],
    };
  });
  const ctx = context();
  try {
    await model.methods.assignBooks.execute(
      { bookIds: [12, 12], shelvesToAssign: [3] },
      ctx.value,
    );
    assertEquals(ctx.written.at(-1)?.spec, "shelfAssignment");
    assertEquals(ctx.written[0].data.shelves, [{ id: 3, name: "Favorites" }]);
    await assertRejects(() =>
      model.methods.assignBooks.execute({ bookIds: [12] }, ctx.value)
    );
  } finally {
    http.restore();
  }
});
