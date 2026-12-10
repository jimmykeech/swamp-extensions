/**
 * Grimmory v3.5.1 records stored by the library behavior.
 *
 * Book, shelf, and library rows are one swamp resource per remote id. Page
 * receipts keep the cursor for the next call. Parsers tolerate missing
 * optional fields and skip rows that have no id.
 *
 * @module
 */
import { z } from "npm:zod@4.1.12";

const shelfRef = z.object({
  id: z.number().int(),
  name: z.string(),
});

/** One library the signed-in user can browse. */
export const Library = z.object({
  id: z.number().int(),
  name: z.string(),
  watch: z.boolean(),
});

/** One book, including the signed-in user's shelves and reading progress. */
export const Book = z.object({
  id: z.number().int(),
  title: z.string(),
  subtitle: z.string(),
  authors: z.array(z.string()),
  seriesName: z.string(),
  seriesNumber: z.number().nullable(),
  genres: z.array(z.string()),
  tags: z.array(z.string()),
  publisher: z.string(),
  publishedDate: z.string(),
  language: z.string(),
  isbn13: z.string(),
  pageCount: z.number().int().nullable(),
  description: z.string(),
  libraryId: z.number().int().nullable(),
  libraryName: z.string(),
  format: z.string(),
  fileName: z.string(),
  addedOn: z.string(),
  lastReadTime: z.string(),
  dateFinished: z.string(),
  readStatus: z.string(),
  personalRating: z.number().int().nullable(),
  progressPercent: z.number().nullable(),
  progressSource: z.string(),
  shelves: z.array(shelfRef),
});

/** One shelf owned by the signed-in user. */
export const Shelf = z.object({
  id: z.number().int(),
  name: z.string(),
  icon: z.string(),
  iconType: z.string(),
  publicShelf: z.boolean(),
  bookCount: z.number().int(),
  userId: z.number().int().nullable(),
});

/** Cursor and totals for the latest book page. */
export const BookPageReceipt = z.object({
  kind: z.enum(["search", "new", "progress"]),
  query: z.string(),
  sort: z.string(),
  status: z.string(),
  since: z.string(),
  total: z.number().int().nullable(),
  returned: z.number().int(),
  nextCursor: z.string(),
  truncated: z.boolean(),
});

/** Books written by the latest shelf assignment. */
export const ShelfAssignment = z.object({
  bookIds: z.array(z.number().int()),
  shelvesToAssign: z.array(z.number().int()),
  shelvesToUnassign: z.array(z.number().int()),
  books: z.array(z.object({
    id: z.number().int(),
    title: z.string(),
    shelves: z.array(shelfRef),
  })),
});

const readStatuses = [
  "UNREAD",
  "READING",
  "RE_READING",
  "READ",
  "PARTIALLY_READ",
  "PAUSED",
  "WONT_READ",
  "ABANDONED",
  "UNSET",
] as const;

const sortPattern = /^(-?[A-Za-z][A-Za-z0-9]*)(,-?[A-Za-z][A-Za-z0-9]*)*$/;

/** Arguments for one page of `GET /api/v1/books/page`. */
export const SearchBooksArgs = z.object({
  query: z.string().max(200).default(""),
  sort: z.string().regex(sortPattern).default("title"),
  facets: z.array(z.string().regex(/^[a-z_]+:[^:]{1,200}$/)).max(20).default(
    [],
  ),
  facetLogic: z.enum(["and", "or", "not"]).default("and"),
  cursor: z.string().min(1).optional(),
  size: z.number().int().min(1).max(100).default(50),
});

/** Arguments for books added at or after `since`, newest first. */
export const ListNewBooksArgs = z.object({
  since: z.iso.datetime().optional(),
  size: z.number().int().min(1).max(100).default(50),
  maxPages: z.number().int().min(1).max(20).default(5),
});

/** Arguments for one book. */
export const GetBookArgs = z.object({
  bookId: z.number().int().positive(),
  withDescription: z.boolean().default(true),
});

/** Arguments for the signed-in user's reading progress. */
export const ListProgressArgs = z.object({
  status: z.enum(readStatuses).optional(),
  minPercent: z.number().min(0).max(100).optional(),
  cursor: z.string().min(1).optional(),
  size: z.number().int().min(1).max(100).default(50),
});

/** Arguments for the books on one shelf. */
export const ShelfBooksArgs = z.object({
  shelfId: z.number().int().positive(),
});

/** Arguments for a new shelf. An existing name is returned unchanged. */
export const CreateShelfArgs = z.object({
  name: z.string().min(1).max(100),
  icon: z.string().min(1).max(50).default("book"),
  iconType: z.enum(["LUCIDE", "CUSTOM_SVG"]).default("LUCIDE"),
  publicShelf: z.boolean().default(false),
});

/** Arguments for adding books to shelves and taking them off. */
export const AssignBooksArgs = z.object({
  bookIds: z.array(z.number().int().positive()).min(1).max(100),
  shelvesToAssign: z.array(z.number().int().positive()).max(50).default([]),
  shelvesToUnassign: z.array(z.number().int().positive()).max(50).default([]),
}).refine(
  (value) =>
    value.shelvesToAssign.length > 0 || value.shelvesToUnassign.length > 0,
  { message: "Provide shelvesToAssign or shelvesToUnassign" },
);

/** Stored library. */
export type LibraryRecord = z.infer<typeof Library>;
/** Stored book. */
export type BookRecord = z.infer<typeof Book>;
/** Stored shelf. */
export type ShelfRecord = z.infer<typeof Shelf>;
/** Stored page receipt. */
export type BookPageReceiptRecord = z.infer<typeof BookPageReceipt>;
/** Stored shelf assignment. */
export type ShelfAssignmentRecord = z.infer<typeof ShelfAssignment>;

/** Swamp data name for a remote id. The prefix keeps specs from sharing a path. */
export function resourceName(prefix: string, id: string): string {
  const clean = id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._]+/, "")
    .slice(0, 70);
  const name = `${prefix}-${clean}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name)) {
    throw new Error(`Grimmory id cannot be stored: ${prefix}`);
  }
  return name;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string =>
    typeof item === "string" && item !== ""
  );
}

function shelfRefs(value: unknown): Array<{ id: number; name: string }> {
  if (!Array.isArray(value)) return [];
  const refs: Array<{ id: number; name: string }> = [];
  for (const item of value) {
    const row = record(item);
    const id = intOrNull(row?.id);
    if (row === null || id === null) continue;
    refs.push({ id, name: text(row.name) });
  }
  return refs;
}

const progressFields = [
  "epubProgress",
  "pdfProgress",
  "cbxProgress",
  "audiobookProgress",
  "koreaderProgress",
  "koboProgress",
] as const;

/**
 * Highest progress percentage on a book, on the 0–100 scale Grimmory returns.
 * KOReader's stored fraction is already multiplied by 100 in that payload.
 */
export function progressOf(
  value: Record<string, unknown>,
): { percent: number | null; source: string } {
  let percent: number | null = null;
  let source = "";
  for (const field of progressFields) {
    const percentage = numberOrNull(record(value[field])?.percentage);
    if (percentage === null) continue;
    if (percent === null || percentage > percent) {
      percent = percentage;
      source = field.replace(/Progress$/, "");
    }
  }
  return { percent, source };
}

/** Parse one library. Returns null when `id` is missing. */
export function libraryRecord(value: unknown): LibraryRecord | null {
  const row = record(value);
  const id = intOrNull(row?.id);
  if (row === null || id === null) return null;
  return Library.parse({
    id,
    name: text(row.name),
    watch: row.watch === true,
  });
}

/** Parse one shelf. Returns null when `id` is missing. */
export function shelfRecord(value: unknown): ShelfRecord | null {
  const row = record(value);
  const id = intOrNull(row?.id);
  if (row === null || id === null) return null;
  return Shelf.parse({
    id,
    name: text(row.name),
    icon: text(row.icon),
    iconType: text(row.iconType),
    publicShelf: row.publicShelf === true,
    bookCount: intOrNull(row.bookCount) ?? 0,
    userId: intOrNull(row.userId),
  });
}

/** Parse one book. Returns null when `id` is missing. */
export function bookRecord(value: unknown): BookRecord | null {
  const row = record(value);
  const id = intOrNull(row?.id);
  if (row === null || id === null) return null;
  const metadata = record(row.metadata) ?? {};
  const file = record(row.primaryFile) ?? {};
  const progress = progressOf(row);
  const title = text(metadata.title) || text(row.title) || "Untitled";
  return Book.parse({
    id,
    title,
    subtitle: text(metadata.subtitle),
    authors: strings(metadata.authors),
    seriesName: text(metadata.seriesName),
    seriesNumber: numberOrNull(metadata.seriesNumber),
    genres: strings(metadata.categories),
    tags: strings(metadata.tags),
    publisher: text(metadata.publisher),
    publishedDate: text(metadata.publishedDate),
    language: text(metadata.language),
    isbn13: text(metadata.isbn13),
    pageCount: intOrNull(metadata.pageCount),
    description: text(metadata.description),
    libraryId: intOrNull(row.libraryId),
    libraryName: text(row.libraryName),
    format: text(file.bookType),
    fileName: text(file.fileName),
    addedOn: text(row.addedOn),
    lastReadTime: text(row.lastReadTime),
    dateFinished: text(row.dateFinished),
    readStatus: text(row.readStatus) || "UNSET",
    personalRating: intOrNull(row.personalRating),
    progressPercent: progress.percent,
    progressSource: progress.source,
    shelves: shelfRefs(row.shelves),
  });
}

/** Cursor from a browse `links` entry whose relation is `next`. */
export function nextCursor(links: unknown): string {
  if (!Array.isArray(links)) return "";
  for (const item of links) {
    const row = record(item);
    if (row === null) continue;
    const rel = row.rel;
    const rels = typeof rel === "string"
      ? [rel]
      : Array.isArray(rel)
      ? rel.filter((entry): entry is string => typeof entry === "string")
      : [];
    if (!rels.includes("next") || typeof row.href !== "string") continue;
    try {
      return new URL(row.href, "https://grimmory.local").searchParams.get(
        "cursor",
      ) ?? "";
    } catch {
      return "";
    }
  }
  return "";
}

/** Parse `GET /api/v1/books/page`. Throws when `content` is not a list. */
export function bookPage(body: unknown): {
  books: BookRecord[];
  total: number | null;
  nextCursor: string;
} {
  const row = record(body);
  if (row === null || !Array.isArray(row.content)) {
    throw new Error("Grimmory book page had no content list");
  }
  const page = record(row.page);
  return {
    books: row.content.flatMap((item) => {
      const book = bookRecord(item);
      return book ? [book] : [];
    }),
    total: intOrNull(page?.totalElements),
    nextCursor: nextCursor(row.links),
  };
}

/** Parse a book list used by shelf and assignment responses. */
export function bookList(body: unknown): BookRecord[] {
  if (!Array.isArray(body)) {
    throw new Error("Grimmory book list was not an array");
  }
  return body.flatMap((item) => {
    const book = bookRecord(item);
    return book ? [book] : [];
  });
}

/** Parse a shelf list. */
export function shelfList(body: unknown): ShelfRecord[] {
  if (!Array.isArray(body)) {
    throw new Error("Grimmory shelf list was not an array");
  }
  return body.flatMap((item) => {
    const shelf = shelfRecord(item);
    return shelf ? [shelf] : [];
  });
}

/** Parse a library list. */
export function libraryList(body: unknown): LibraryRecord[] {
  if (!Array.isArray(body)) {
    throw new Error("Grimmory library list was not an array");
  }
  return body.flatMap((item) => {
    const library = libraryRecord(item);
    return library ? [library] : [];
  });
}

/** True when `addedOn` is present and earlier than `since`. */
export function addedBefore(addedOn: string, since: string): boolean {
  const added = Date.parse(addedOn);
  const cutoff = Date.parse(since);
  if (Number.isNaN(added) || Number.isNaN(cutoff)) return false;
  return added < cutoff;
}
