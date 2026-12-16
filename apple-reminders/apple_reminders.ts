/**
 * Apple Reminders on the Mac running Swamp.
 *
 * EventKit is reached through osascript so the helper uses the Reminders
 * permission macOS grants that process. One fetch returns the library. There
 * is no Reminders cloud API: the behavior only sees reminders on this Mac.
 *
 * @module
 */
import { z } from "npm:zod@4";

const DENIED =
  "Reminders access was denied. Allow osascript under System Settings → Privacy & Security → Reminders, then run this again.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;

const GlobalArgsSchema = z.object({
  defaultList: z.string().min(1).optional().describe(
    "Reminder list name or id used when a method omits list. Omit to use the Mac's default list for new reminders.",
  ),
});

const PrioritySchema = z.enum(["none", "low", "medium", "high"]);

const ListSchema = z.object({
  id: z.string(),
  name: z.string(),
  source: z.string().nullable(),
  writable: z.boolean(),
  fetchedAt: z.string(),
});

const ReminderSchema = z.object({
  id: z.string(),
  listId: z.string(),
  listName: z.string(),
  name: z.string(),
  body: z.string().nullable(),
  completed: z.boolean(),
  completionDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  allDay: z.boolean(),
  priority: PrioritySchema,
  remindAt: z.string().nullable(),
  creationDate: z.string().nullable(),
  modificationDate: z.string().nullable(),
  url: z.string().nullable(),
  fetchedAt: z.string(),
});

const BridgeList = ListSchema.omit({ fetchedAt: true });
const BridgeReminder = ReminderSchema.omit({ fetchedAt: true });

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;
type ListRecord = z.infer<typeof ListSchema>;
type ReminderRecord = z.infer<typeof ReminderSchema>;
type Priority = z.infer<typeof PrioritySchema>;

type DuePayload =
  | { allDay: true; year: number; month: number; day: number }
  | { allDay: false; iso: string };

type BridgeRequest = { op: string } & Record<string, unknown>;

type BridgeResult = {
  ok: true;
  lists?: unknown;
  reminders?: unknown;
  reminder?: unknown;
  id?: unknown;
};

type CommandOutput = { code: number; stdout: string; stderr: string };

type TraceHeaders = { traceparent?: string; tracestate?: string };

/** Options for {@link runBridge}. `exec` replaces osascript in tests. */
export type BridgeOptions = {
  signal?: AbortSignal;
  traceHeaders?: TraceHeaders;
  exec?: (payload: string, signal: AbortSignal) => Promise<CommandOutput>;
};

type BridgeFn = (request: BridgeRequest) => Promise<BridgeResult>;

type StoredRow = { name: string; attributes?: Record<string, unknown> };

type Ctx = {
  globalArgs: GlobalArgs;
  definition?: { name: string };
  signal?: AbortSignal;
  traceHeaders?: TraceHeaders;
  extensionFile?: (path: string) => string;
  logger?: { info: (message: string, props?: Record<string, unknown>) => void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  deleteResource?: (name: string) => Promise<void>;
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<StoredRow[]>;
};

type WithBridge = { _bridge?: BridgeFn };

/**
 * Run the EventKit helper and return its JSON result.
 *
 * The request is one JSON argument. osascript's text comes back as a result
 * object. A helper `{ ok: false }` becomes a thrown error before any data is
 * written.
 */
export async function runBridge(
  scriptPath: string,
  request: BridgeRequest,
  options: BridgeOptions = {},
): Promise<BridgeResult> {
  if (options.signal?.aborted) throw new Error("Reminders was cancelled");
  const payload = JSON.stringify(request);
  const timeout = AbortSignal.timeout(150_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  let output: CommandOutput;
  try {
    output = options.exec
      ? await options.exec(payload, signal)
      : await runOsascript(scriptPath, payload, signal, options.traceHeaders);
  } catch (error) {
    if (
      options.signal?.aborted ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      throw new Error("Reminders was cancelled");
    }
    throw error;
  }
  return interpret(output);
}

async function runOsascript(
  scriptPath: string,
  payload: string,
  signal: AbortSignal,
  traceHeaders?: TraceHeaders,
): Promise<CommandOutput> {
  const env: Record<string, string> = {};
  if (traceHeaders?.traceparent) env.TRACEPARENT = traceHeaders.traceparent;
  if (traceHeaders?.tracestate) env.TRACESTATE = traceHeaders.tracestate;
  // EventKit is only available to a local macOS process. osascript is that process.
  // swamp-quality-ignore deno-command
  const command = new Deno.Command("osascript", {
    args: ["-l", "JavaScript", scriptPath, "--", payload],
    stdout: "piped",
    stderr: "piped",
    signal,
    env: Object.keys(env).length > 0 ? env : undefined,
  });
  const output = await command.output();
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return {
    code: output.code,
    stdout: decode(output.stdout),
    stderr: decode(output.stderr),
  };
}

function interpret(output: CommandOutput): BridgeResult {
  const stderr = output.stderr.trim();
  if (/not authorized to send apple events to reminders/i.test(stderr)) {
    throw new Error(DENIED);
  }
  const parsed = parseJson(output.stdout);
  if (
    parsed && typeof parsed === "object" && parsed !== null && "ok" in parsed
  ) {
    const body = parsed as { ok?: boolean; error?: unknown };
    if (body.ok === true) return parsed as BridgeResult;
    const message = typeof body.error === "string" && body.error.trim()
      ? body.error.trim()
      : "Reminders failed";
    throw new Error(message);
  }
  if (output.code !== 0) {
    const detail = stderr || output.stdout.trim();
    throw new Error(detail ? clip(detail) : "Reminders helper failed");
  }
  throw new Error("Reminders helper returned unreadable output");
}

function parseJson(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const line = trimmed.split("\n").reverse().find((item) =>
      item.startsWith("{")
    );
    if (!line) return undefined;
    try {
      return JSON.parse(line);
    } catch {
      return undefined;
    }
  }
}

function clip(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}

function invalidDue(value: string): Error {
  const shown = value.length > 80 ? `${value.slice(0, 80)}…` : value;
  return new Error(
    `dueDate must be YYYY-MM-DD or an ISO-8601 date-time (got ${shown})`,
  );
}

function parseDue(value: string): DuePayload {
  const dateOnly = DATE_ONLY.exec(value);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      month < 1 || month > 12 ||
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw invalidDue(value);
    }
    return { allDay: true, year, month, day };
  }
  if (!DATE_TIME.test(value) || Number.isNaN(new Date(value).getTime())) {
    throw invalidDue(value);
  }
  return { allDay: false, iso: new Date(value).toISOString() };
}

function parseRemindAt(value: string): string {
  if (
    DATE_ONLY.test(value) || !DATE_TIME.test(value) ||
    Number.isNaN(new Date(value).getTime())
  ) {
    const shown = value.length > 80 ? `${value.slice(0, 80)}…` : value;
    throw new Error(`remindAt must be an ISO-8601 date-time (got ${shown})`);
  }
  return new Date(value).toISOString();
}

function normalizeReminderId(id: string): string {
  const trimmed = id.trim().replace(/^x-apple-reminder:\/\//i, "");
  if (!UUID.test(trimmed)) {
    throw new Error("reminder id must be a Reminders identifier");
  }
  return trimmed.toUpperCase();
}

function chosenList(
  arg: string | undefined,
  fallback: string | undefined,
): string | undefined {
  const value = (arg ?? fallback)?.trim();
  if (value === undefined || value === "") {
    if (arg !== undefined && arg.trim() === "") {
      throw new Error("list cannot be empty");
    }
    return undefined;
  }
  return UUID.test(value) ? value.toUpperCase() : value;
}

function dueField(value: string | undefined): DuePayload | null | undefined {
  if (value === undefined) return undefined;
  if (value === "") return null;
  return parseDue(value);
}

function remindField(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === "") return null;
  return parseRemindAt(value);
}

function bridgeFor(args: WithBridge, ctx: Ctx): BridgeFn {
  if (args._bridge) return args._bridge;
  if (!ctx.extensionFile) {
    throw new Error("Reminders helper script is missing from the extension");
  }
  const script = ctx.extensionFile("reminders.txt");
  return (request) =>
    runBridge(script, request, {
      signal: ctx.signal,
      traceHeaders: ctx.traceHeaders,
    });
}

function expectLists(value: unknown, fetchedAt: string): ListRecord[] {
  const parsed = z.array(BridgeList).safeParse(value);
  if (!parsed.success) {
    throw new Error("Reminders helper returned unexpected lists");
  }
  return parsed.data.map((list) => ({ ...list, fetchedAt }));
}

function expectReminders(value: unknown, fetchedAt: string): ReminderRecord[] {
  const parsed = z.array(BridgeReminder).safeParse(value);
  if (!parsed.success) {
    throw new Error("Reminders helper returned unexpected reminders");
  }
  return parsed.data.map((reminder) => ({ ...reminder, fetchedAt }));
}

function expectReminder(value: unknown, fetchedAt: string): ReminderRecord {
  const parsed = BridgeReminder.safeParse(value);
  if (!parsed.success) {
    throw new Error("Reminders helper returned an unexpected reminder");
  }
  return { ...parsed.data, fetchedAt };
}

async function stored(ctx: Ctx, spec: string): Promise<StoredRow[]> {
  if (typeof ctx.readModelData !== "function" || !ctx.definition?.name) {
    return [];
  }
  return await ctx.readModelData(ctx.definition.name, spec);
}

async function dropStale(
  ctx: Ctx,
  rows: StoredRow[],
  seen: Set<string>,
  list: string | undefined,
): Promise<void> {
  if (!ctx.deleteResource) return;
  for (const row of rows) {
    if (seen.has(row.name)) continue;
    const attributes = row.attributes ?? {};
    if (
      list !== undefined &&
      attributes.listId !== list &&
      attributes.listName !== list
    ) continue;
    await ctx.deleteResource(row.name);
  }
}

async function writeLists(
  ctx: Ctx,
  lists: ListRecord[],
): Promise<Array<{ name: string }>> {
  const previous = await stored(ctx, "list");
  const seen = new Set<string>();
  const handles = [];
  for (const list of lists) {
    const name = `list-${list.id}`;
    seen.add(name);
    handles.push(await ctx.writeResource("list", name, list));
  }
  await dropStale(ctx, previous, seen, undefined);
  return handles;
}

async function writeReminders(
  ctx: Ctx,
  reminders: ReminderRecord[],
  list: string | undefined,
): Promise<Array<{ name: string }>> {
  const previous = await stored(ctx, "reminder");
  const seen = new Set<string>();
  const handles = [];
  for (const reminder of reminders) {
    const name = `reminder-${reminder.id}`;
    seen.add(name);
    handles.push(await ctx.writeResource("reminder", name, reminder));
  }
  await dropStale(ctx, previous, seen, list);
  return handles;
}

/**
 * Local Apple Reminders behavior.
 *
 * Methods read or change the Reminders library on this Mac and record each
 * list and reminder as its own data item.
 */
export const behavior = {
  type: "@jamesakeech/apple-reminders",
  version: "2026.12.16.1",
  globalArguments: GlobalArgsSchema,
  checks: {
    macos: {
      description:
        "Apple Reminders is available on the Mac running this behavior",
      execute: () => {
        if (Deno.build.os === "darwin") return { pass: true };
        return {
          pass: false,
          errors: [
            "Apple Reminders requires macOS. Run this behavior on the Mac that holds the reminders.",
          ],
        };
      },
    },
  },
  resources: {
    list: {
      description: "One Reminders list on this Mac",
      schema: ListSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    reminder: {
      description: "One reminder on this Mac",
      schema: ReminderSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    lists: {
      description: "Record every Reminders list on this Mac.",
      arguments: z.object({}),
      execute: async (args: WithBridge, ctx: Ctx) => {
        const result = await bridgeFor(args, ctx)({ op: "lists" });
        const lists = expectLists(result.lists, new Date().toISOString());
        ctx.logger?.info("Recorded {count} Reminders list(s)", {
          count: lists.length,
        });
        return { dataHandles: await writeLists(ctx, lists) };
      },
    },
    reminders: {
      description:
        "Record reminders on this Mac. Open reminders only, unless includeCompleted is set. " +
        "Pass list to read one list; otherwise every list is read. Drops stored reminders from that scope that are no longer returned.",
      arguments: z.object({
        list: z.string().optional().describe(
          "List name or id. Omit to read every list.",
        ),
        includeCompleted: z.boolean().default(false).describe(
          "Also record completed reminders",
        ),
      }),
      execute: async (
        args: { list?: string; includeCompleted?: boolean } & WithBridge,
        ctx: Ctx,
      ) => {
        const list = chosenList(args.list, undefined);
        const request: BridgeRequest = {
          op: "reminders",
          includeCompleted: args.includeCompleted ?? false,
        };
        if (list) request.list = list;
        const result = await bridgeFor(args, ctx)(request);
        const reminders = expectReminders(
          result.reminders,
          new Date().toISOString(),
        );
        ctx.logger?.info("Recorded {count} reminder(s)", {
          count: reminders.length,
        });
        return { dataHandles: await writeReminders(ctx, reminders, list) };
      },
    },
    sync: {
      description:
        "Record every Reminders list and the reminders in scope. Open reminders only, unless includeCompleted is set. " +
        "Drops stored lists that no longer exist and stored reminders in scope that are no longer returned.",
      arguments: z.object({
        list: z.string().optional().describe(
          "Limit reminders to this list name or id. Omit to record reminders from every list. Lists are always recorded in full.",
        ),
        includeCompleted: z.boolean().default(false).describe(
          "Also record completed reminders",
        ),
      }),
      execute: async (
        args: { list?: string; includeCompleted?: boolean } & WithBridge,
        ctx: Ctx,
      ) => {
        const list = chosenList(args.list, undefined);
        const request: BridgeRequest = {
          op: "sync",
          includeCompleted: args.includeCompleted ?? false,
        };
        if (list) request.list = list;
        const result = await bridgeFor(args, ctx)(request);
        const fetchedAt = new Date().toISOString();
        const lists = expectLists(result.lists, fetchedAt);
        const reminders = expectReminders(result.reminders, fetchedAt);
        ctx.logger?.info(
          "Recorded {lists} list(s) and {reminders} reminder(s)",
          {
            lists: lists.length,
            reminders: reminders.length,
          },
        );
        return {
          dataHandles: [
            ...await writeLists(ctx, lists),
            ...await writeReminders(ctx, reminders, list),
          ],
        };
      },
    },
    get: {
      description: "Record one reminder by id.",
      arguments: z.object({
        id: z.string().min(1).describe(
          "Reminder id, or an x-apple-reminder:// id",
        ),
      }),
      execute: async (args: { id: string } & WithBridge, ctx: Ctx) => {
        const id = normalizeReminderId(args.id);
        const result = await bridgeFor(args, ctx)({ op: "get", id });
        const reminder = expectReminder(
          result.reminder,
          new Date().toISOString(),
        );
        ctx.logger?.info("Recorded a reminder");
        const handle = await ctx.writeResource(
          "reminder",
          `reminder-${reminder.id}`,
          reminder,
        );
        return { dataHandles: [handle] };
      },
    },
    create: {
      description:
        "Add a reminder. dueDate is YYYY-MM-DD for an all-day deadline, or an ISO-8601 date-time when it has a time. " +
        "remindAt is the notification time. priority is none, low, medium, or high.",
      arguments: z.object({
        name: z.string().min(1).meta({ data: true }).describe("Reminder title"),
        list: z.string().optional().describe(
          "List name or id. Omit to use defaultList, or the Mac's default list.",
        ),
        body: z.string().meta({ data: true }).optional().describe("Notes"),
        dueDate: z.string().optional().describe(
          "YYYY-MM-DD or an ISO-8601 date-time",
        ),
        remindAt: z.string().optional().describe(
          "ISO-8601 date-time for the notification",
        ),
        priority: PrioritySchema.default("none").describe(
          "none, low, medium, or high",
        ),
      }),
      execute: async (
        args: {
          name: string;
          list?: string;
          body?: string;
          dueDate?: string;
          remindAt?: string;
          priority?: Priority;
        } & WithBridge,
        ctx: Ctx,
      ) => {
        const request: BridgeRequest = {
          op: "create",
          name: args.name,
          priority: args.priority ?? "none",
        };
        const list = chosenList(args.list, ctx.globalArgs.defaultList);
        if (list) request.list = list;
        if (args.body !== undefined) request.body = args.body;
        const due = dueField(args.dueDate);
        if (due === null) throw invalidDue("");
        if (due) request.due = due;
        const remindAt = remindField(args.remindAt);
        if (remindAt === null) {
          throw new Error("remindAt must be an ISO-8601 date-time (got )");
        }
        if (remindAt) request.remindAt = remindAt;
        const result = await bridgeFor(args, ctx)(request);
        const reminder = expectReminder(
          result.reminder,
          new Date().toISOString(),
        );
        ctx.logger?.info("Created a reminder in {list}", {
          list: reminder.listName,
        });
        const handle = await ctx.writeResource(
          "reminder",
          `reminder-${reminder.id}`,
          reminder,
        );
        return { dataHandles: [handle] };
      },
    },
    update: {
      description:
        "Change a reminder's name, notes, priority, due date, or notification time. " +
        "An empty dueDate, remindAt, or body clears that field.",
      arguments: z.object({
        id: z.string().min(1).describe(
          "Reminder id, or an x-apple-reminder:// id",
        ),
        name: z.string().meta({ data: true }).optional().describe(
          "Replacement title",
        ),
        body: z.string().meta({ data: true }).optional().describe(
          "Replacement notes. An empty string clears the notes.",
        ),
        dueDate: z.string().optional().describe(
          "YYYY-MM-DD or an ISO-8601 date-time. An empty string clears the due date.",
        ),
        remindAt: z.string().optional().describe(
          "ISO-8601 notification time. An empty string clears the notification.",
        ),
        priority: PrioritySchema.optional().describe(
          "none, low, medium, or high",
        ),
      }),
      execute: async (
        args: {
          id: string;
          name?: string;
          body?: string;
          dueDate?: string;
          remindAt?: string;
          priority?: Priority;
        } & WithBridge,
        ctx: Ctx,
      ) => {
        const request: BridgeRequest = {
          op: "update",
          id: normalizeReminderId(args.id),
        };
        if (args.name !== undefined) {
          if (!args.name.trim()) throw new Error("name cannot be empty");
          request.name = args.name;
        }
        if (args.body !== undefined) request.body = args.body;
        const due = dueField(args.dueDate);
        if (due !== undefined) request.due = due;
        const remindAt = remindField(args.remindAt);
        if (remindAt !== undefined) request.remindAt = remindAt;
        if (args.priority !== undefined) request.priority = args.priority;
        const changes = ["name", "body", "due", "remindAt", "priority"].filter((
          key,
        ) => key in request);
        if (changes.length === 0) {
          throw new Error(
            "update needs a name, body, priority, dueDate, or remindAt",
          );
        }
        const result = await bridgeFor(args, ctx)(request);
        const reminder = expectReminder(
          result.reminder,
          new Date().toISOString(),
        );
        ctx.logger?.info("Updated a reminder");
        const handle = await ctx.writeResource(
          "reminder",
          `reminder-${reminder.id}`,
          reminder,
        );
        return { dataHandles: [handle] };
      },
    },
    complete: {
      description:
        "Mark a reminder complete, or open it again when completed is false.",
      arguments: z.object({
        id: z.string().min(1).describe(
          "Reminder id, or an x-apple-reminder:// id",
        ),
        completed: z.boolean().default(true).describe(
          "Set false to mark the reminder open",
        ),
      }),
      execute: async (
        args: { id: string; completed?: boolean } & WithBridge,
        ctx: Ctx,
      ) => {
        const result = await bridgeFor(args, ctx)({
          op: "complete",
          id: normalizeReminderId(args.id),
          completed: args.completed ?? true,
        });
        const reminder = expectReminder(
          result.reminder,
          new Date().toISOString(),
        );
        ctx.logger?.info("Set reminder completion");
        const handle = await ctx.writeResource(
          "reminder",
          `reminder-${reminder.id}`,
          reminder,
        );
        return { dataHandles: [handle] };
      },
    },
    delete: {
      description:
        "Delete a reminder from Reminders and remove its stored record. An id that is already gone succeeds.",
      arguments: z.object({
        id: z.string().min(1).describe(
          "Reminder id, or an x-apple-reminder:// id",
        ),
      }),
      execute: async (args: { id: string } & WithBridge, ctx: Ctx) => {
        const id = normalizeReminderId(args.id);
        const result = await bridgeFor(args, ctx)({ op: "delete", id });
        const deleted = typeof result.id === "string" && result.id
          ? normalizeReminderId(result.id)
          : id;
        await ctx.deleteResource?.(`reminder-${deleted}`);
        ctx.logger?.info("Deleted a reminder");
        return { dataHandles: [] };
      },
    },
  },
};
