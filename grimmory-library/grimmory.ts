/**
 * Query a Grimmory library from swamp.
 *
 * Search books, list ones added recently, read the signed-in user's progress,
 * and add books to that user's shelves. Each remote id is one swamp resource.
 * The password stays in the vault.
 *
 * Targets Grimmory v3.5.1. Shelves and progress belong to the account named
 * by `username`. A repeat of `createShelf` with the same name returns the
 * existing shelf. `assignBooks` sends the same shelf sets again without
 * creating duplicate memberships.
 *
 * @module
 */
import { z } from "npm:zod@4.1.12";
import { grimmoryProbe, grimmorySend, type GrimmoryTarget } from "./client.ts";
import {
  addedBefore,
  AssignBooksArgs,
  Book,
  bookList,
  bookPage,
  BookPageReceipt,
  type BookPageReceiptRecord,
  type BookRecord,
  bookRecord,
  CreateShelfArgs,
  GetBookArgs,
  Library,
  libraryList,
  ListNewBooksArgs,
  ListProgressArgs,
  resourceName,
  SearchBooksArgs,
  Shelf,
  ShelfAssignment,
  ShelfBooksArgs,
  shelfList,
  type ShelfRecord,
  shelfRecord,
} from "./records.ts";

const GlobalArgs = z.object({
  baseUrl: z.url(),
  username: z.string().min(1),
  password: z.string().min(1).meta({ sensitive: true }),
});

type Globals = z.infer<typeof GlobalArgs>;

interface Write {
  (
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ): Promise<{ name: string }>;
}

interface Log {
  info: (message: string, properties?: Record<string, unknown>) => void;
}

interface MethodContext {
  globalArgs: Globals;
  signal?: AbortSignal;
  writeResource: Write;
  logger: Log;
}

interface CheckContext {
  globalArgs: Globals;
  signal?: AbortSignal;
}

const resource = {
  description: "",
  lifetime: "infinite" as const,
  garbageCollection: 30,
};

function data(value: object): Record<string, unknown> {
  return { ...value };
}

function targetOf(globals: Globals, signal?: AbortSignal): GrimmoryTarget {
  return {
    baseUrl: globals.baseUrl,
    username: globals.username,
    password: globals.password,
    signal,
  };
}

interface PageQuery {
  query?: string;
  sort?: string;
  facets?: string[];
  facetLogic?: "and" | "or" | "not";
  cursor?: string;
  size?: number;
}

async function fetchPage(target: GrimmoryTarget, query: PageQuery) {
  const response = await grimmorySend(target, {
    method: "GET",
    path: "/api/v1/books/page",
    query: {
      query: query.query || undefined,
      sort: query.sort || undefined,
      facet: query.facets && query.facets.length > 0 ? query.facets : undefined,
      facet_logic: query.facets && query.facets.length > 0
        ? query.facetLogic
        : undefined,
      cursor: query.cursor || undefined,
      size: query.cursor ? undefined : query.size,
    },
  });
  return bookPage(response.body);
}

async function writeBook(
  write: Write,
  book: BookRecord,
): Promise<{ name: string }> {
  return await write(
    "book",
    resourceName("book", String(book.id)),
    data(Book.parse(book)),
  );
}

async function writeBooks(
  write: Write,
  books: BookRecord[],
): Promise<Array<{ name: string }>> {
  const handles = [];
  for (const book of books) handles.push(await writeBook(write, book));
  return handles;
}

async function writeReceipt(
  write: Write,
  name: string,
  receipt: BookPageReceiptRecord,
): Promise<{ name: string }> {
  return await write(
    "bookPage",
    name,
    data(BookPageReceipt.parse(receipt)),
  );
}

/** List libraries the signed-in user can open. */
async function listLibraries(
  _args: Record<string, never>,
  context: MethodContext,
) {
  context.logger.info("Listing Grimmory libraries");
  const response = await grimmorySend(
    targetOf(context.globalArgs, context.signal),
    { method: "GET", path: "/api/v1/libraries" },
  );
  const libraries = libraryList(response.body);
  context.logger.info("Listed {count} Grimmory libraries", {
    count: libraries.length,
  });
  const handles = [];
  for (const library of libraries) {
    handles.push(
      await context.writeResource(
        "library",
        resourceName("library", String(library.id)),
        data(Library.parse(library)),
      ),
    );
  }
  return { dataHandles: handles };
}

/** Search one page of books and store the cursor for the next page. */
async function searchBooks(
  raw: z.input<typeof SearchBooksArgs>,
  context: MethodContext,
) {
  const args = SearchBooksArgs.parse(raw);
  context.logger.info("Searching Grimmory books");
  const page = await fetchPage(
    targetOf(context.globalArgs, context.signal),
    args,
  );
  const handles = await writeBooks(context.writeResource, page.books);
  handles.push(
    await writeReceipt(context.writeResource, "books-page", {
      kind: "search",
      query: args.query,
      sort: args.sort,
      status: "",
      since: "",
      total: page.total,
      returned: page.books.length,
      nextCursor: page.nextCursor,
      truncated: page.nextCursor !== "",
    }),
  );
  context.logger.info("Stored {count} Grimmory books", {
    count: page.books.length,
  });
  return { dataHandles: handles };
}

/** List books newest first. Stops once a page passes `since`. */
async function listNewBooks(
  raw: z.input<typeof ListNewBooksArgs>,
  context: MethodContext,
) {
  const args = ListNewBooksArgs.parse(raw);
  context.logger.info("Listing new Grimmory books");
  const target = targetOf(context.globalArgs, context.signal);
  const books: BookRecord[] = [];
  let cursor = "";
  let total: number | null = null;
  let truncated = false;
  for (let pageNumber = 0; pageNumber < args.maxPages; pageNumber++) {
    const page = await fetchPage(target, {
      sort: "-addedOn",
      cursor: cursor || undefined,
      size: args.size,
    });
    total = page.total;
    let reachedOlder = false;
    for (const book of page.books) {
      if (args.since && addedBefore(book.addedOn, args.since)) {
        reachedOlder = true;
        break;
      }
      books.push(book);
    }
    if (reachedOlder || page.nextCursor === "") {
      truncated = false;
      break;
    }
    cursor = page.nextCursor;
    truncated = pageNumber + 1 >= args.maxPages;
  }
  const handles = await writeBooks(context.writeResource, books);
  handles.push(
    await writeReceipt(context.writeResource, "new-books", {
      kind: "new",
      query: "",
      sort: "-addedOn",
      status: "",
      since: args.since ?? "",
      total,
      returned: books.length,
      nextCursor: truncated ? cursor : "",
      truncated,
    }),
  );
  context.logger.info("Stored {count} new Grimmory books", {
    count: books.length,
  });
  return { dataHandles: handles };
}

/** Read one book, including its description when requested. */
async function getBook(
  raw: z.input<typeof GetBookArgs>,
  context: MethodContext,
) {
  const args = GetBookArgs.parse(raw);
  context.logger.info("Reading Grimmory book {bookId}", {
    bookId: args.bookId,
  });
  const response = await grimmorySend(
    targetOf(context.globalArgs, context.signal),
    {
      method: "GET",
      path: `/api/v1/books/${args.bookId}`,
      query: { withDescription: args.withDescription },
    },
  );
  const book = bookRecord(response.body);
  if (!book) throw new Error("Grimmory book response had no id");
  const handle = await writeBook(context.writeResource, book);
  context.logger.info("Stored Grimmory book {bookId}", { bookId: book.id });
  return { dataHandles: [handle] };
}

/** List the signed-in user's progress, most recently read first. */
async function listProgress(
  raw: z.input<typeof ListProgressArgs>,
  context: MethodContext,
) {
  const args = ListProgressArgs.parse(raw);
  context.logger.info("Listing Grimmory reading progress");
  const page = await fetchPage(
    targetOf(context.globalArgs, context.signal),
    {
      sort: "-lastReadTime",
      facets: args.status ? [`read_status:${args.status}`] : [],
      facetLogic: "and",
      cursor: args.cursor,
      size: args.size,
    },
  );
  const books = page.books.filter((book) =>
    args.minPercent === undefined ||
    (book.progressPercent !== null && book.progressPercent >= args.minPercent)
  );
  const handles = await writeBooks(context.writeResource, books);
  handles.push(
    await writeReceipt(context.writeResource, "reading-progress", {
      kind: "progress",
      query: "",
      sort: "-lastReadTime",
      status: args.status ?? "",
      since: "",
      total: page.total,
      returned: books.length,
      nextCursor: page.nextCursor,
      truncated: page.nextCursor !== "",
    }),
  );
  context.logger.info("Stored {count} Grimmory progress rows", {
    count: books.length,
  });
  return { dataHandles: handles };
}

/** List shelves that belong to the signed-in user. */
async function listShelves(
  _args: Record<string, never>,
  context: MethodContext,
) {
  context.logger.info("Listing Grimmory shelves");
  const response = await grimmorySend(
    targetOf(context.globalArgs, context.signal),
    { method: "GET", path: "/api/v1/shelves" },
  );
  const shelves = shelfList(response.body);
  context.logger.info("Listed {count} Grimmory shelves", {
    count: shelves.length,
  });
  return {
    dataHandles: await writeShelves(context.writeResource, shelves),
  };
}

async function writeShelves(
  write: Write,
  shelves: ShelfRecord[],
): Promise<Array<{ name: string }>> {
  const handles = [];
  for (const shelf of shelves) {
    handles.push(
      await write(
        "shelf",
        resourceName("shelf", String(shelf.id)),
        data(Shelf.parse(shelf)),
      ),
    );
  }
  return handles;
}

/** List the books currently on one shelf. */
async function listShelfBooks(
  raw: z.input<typeof ShelfBooksArgs>,
  context: MethodContext,
) {
  const args = ShelfBooksArgs.parse(raw);
  context.logger.info("Listing books on Grimmory shelf {shelfId}", {
    shelfId: args.shelfId,
  });
  const response = await grimmorySend(
    targetOf(context.globalArgs, context.signal),
    { method: "GET", path: `/api/v1/shelves/${args.shelfId}/books` },
  );
  const books = bookList(response.body);
  const handles = await writeBooks(context.writeResource, books);
  context.logger.info("Stored {count} books from Grimmory shelf {shelfId}", {
    count: books.length,
    shelfId: args.shelfId,
  });
  return { dataHandles: handles };
}

/** Create a shelf, or return the existing shelf when the name already exists. */
async function createShelf(
  raw: z.input<typeof CreateShelfArgs>,
  context: MethodContext,
) {
  const args = CreateShelfArgs.parse(raw);
  context.logger.info("Creating Grimmory shelf");
  const name = args.name.trim();
  if (name === "") throw new Error("Grimmory shelf name is empty");
  const target = targetOf(context.globalArgs, context.signal);
  const current = await grimmorySend(target, {
    method: "GET",
    path: "/api/v1/shelves",
  });
  const existing = shelfList(current.body).find((shelf) =>
    shelf.name.localeCompare(name, undefined, { sensitivity: "accent" }) === 0
  );
  if (existing) {
    context.logger.info("Returned existing Grimmory shelf {shelfId}", {
      shelfId: existing.id,
    });
    const handle = await context.writeResource(
      "shelf",
      resourceName("shelf", String(existing.id)),
      data(Shelf.parse(existing)),
    );
    return { dataHandles: [handle] };
  }
  const created = await grimmorySend(target, {
    method: "POST",
    path: "/api/v1/shelves",
    body: {
      name,
      icon: args.icon,
      iconType: args.iconType,
      publicShelf: args.publicShelf,
    },
  });
  const shelf = shelfRecord(created.body);
  if (!shelf) throw new Error("Grimmory shelf response had no id");
  context.logger.info("Created Grimmory shelf {shelfId}", {
    shelfId: shelf.id,
  });
  const handle = await context.writeResource(
    "shelf",
    resourceName("shelf", String(shelf.id)),
    data(Shelf.parse(shelf)),
  );
  return { dataHandles: [handle] };
}

function unique(ids: number[]): number[] {
  return [...new Set(ids)];
}

/** Add books to shelves and take them off. Does not delete books or shelves. */
async function assignBooks(
  raw: z.input<typeof AssignBooksArgs>,
  context: MethodContext,
) {
  const args = AssignBooksArgs.parse(raw);
  const bookIds = unique(args.bookIds);
  const shelvesToAssign = unique(args.shelvesToAssign);
  const shelvesToUnassign = unique(args.shelvesToUnassign);
  context.logger.info("Assigning {count} Grimmory books to shelves", {
    count: bookIds.length,
  });
  const response = await grimmorySend(
    targetOf(context.globalArgs, context.signal),
    {
      method: "POST",
      path: "/api/v1/books/shelves",
      body: { bookIds, shelvesToAssign, shelvesToUnassign },
    },
  );
  const books = bookList(response.body);
  const handles = await writeBooks(context.writeResource, books);
  handles.push(
    await context.writeResource(
      "shelfAssignment",
      "shelf-assignment",
      data(ShelfAssignment.parse({
        bookIds,
        shelvesToAssign,
        shelvesToUnassign,
        books: books.map((book) => ({
          id: book.id,
          title: book.title,
          shelves: book.shelves,
        })),
      })),
    ),
  );
  context.logger.info("Stored {count} Grimmory books after shelf assignment", {
    count: books.length,
  });
  return { dataHandles: handles };
}

/** Model for one Grimmory user's library, progress, and shelves. */
export const model = {
  type: "@jamesakeech/grimmory-library",
  version: "2026.12.08.1",
  globalArguments: GlobalArgs,
  resources: {
    library: {
      ...resource,
      description: "One Grimmory library the signed-in user can browse",
      schema: Library,
    },
    book: {
      ...resource,
      description: "One Grimmory book with the signed-in user's progress",
      schema: Book,
    },
    shelf: {
      ...resource,
      description: "One shelf owned by the signed-in user",
      schema: Shelf,
    },
    bookPage: {
      ...resource,
      description: "Cursor and totals for the latest book page",
      schema: BookPageReceipt,
    },
    shelfAssignment: {
      ...resource,
      description: "Books written by the latest shelf assignment",
      schema: ShelfAssignment,
    },
  },
  checks: {
    "api-ready": {
      description:
        "Grimmory accepts the username and password and lists libraries",
      labels: ["live"],
      execute: async (context: CheckContext) => {
        const failure = await grimmoryProbe(
          targetOf(context.globalArgs, context.signal),
        );
        if (failure) return { pass: false, errors: [failure] };
        return { pass: true };
      },
    },
  },
  methods: {
    listLibraries: {
      description: "List libraries the signed-in user can browse",
      kind: "list" as const,
      arguments: z.object({}),
      execute: listLibraries,
    },
    searchBooks: {
      description:
        "Search one page of books. Pass nextCursor from bookPage to continue",
      kind: "list" as const,
      arguments: SearchBooksArgs,
      execute: searchBooks,
    },
    listNewBooks: {
      description:
        "List books newest first, optionally only those added at or after since",
      kind: "list" as const,
      arguments: ListNewBooksArgs,
      execute: listNewBooks,
    },
    getBook: {
      description: "Read one book, including its description",
      kind: "read" as const,
      arguments: GetBookArgs,
      execute: getBook,
    },
    listProgress: {
      description:
        "List reading progress for the signed-in user, most recently read first",
      kind: "list" as const,
      arguments: ListProgressArgs,
      execute: listProgress,
    },
    listShelves: {
      description: "List shelves that belong to the signed-in user",
      kind: "list" as const,
      arguments: z.object({}),
      execute: listShelves,
    },
    listShelfBooks: {
      description: "List the books on one shelf",
      kind: "list" as const,
      arguments: ShelfBooksArgs,
      execute: listShelfBooks,
    },
    createShelf: {
      description:
        "Create a shelf for the signed-in user. The same name returns the existing shelf",
      arguments: CreateShelfArgs,
      execute: createShelf,
    },
    assignBooks: {
      description: "Add books to the signed-in user's shelves or take them off",
      arguments: AssignBooksArgs,
      execute: assignBooks,
    },
  },
};
