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

const AUTOMATION =
  "osascript is not allowed to control Reminders. Allow it under System Settings → Privacy & Security → Automation, then run this again.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;

const GlobalArgsSchema = z.object({
  defaultList: z.string().min(1).optional().describe(
    "List name or id for create when list is omitted. reminders and sync still read every list unless they are given one. Omit to use the Mac's default list for new reminders.",
  ),
});

const PrioritySchema = z.enum(["none", "low", "medium", "high"]);

const AlarmSchema = z.object({
  absolute: z.string().nullable(),
  offsetSeconds: z.number().nullable(),
});

const RecurrenceSchema = z.object({
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().positive(),
});

const AlarmArgSchema = z.object({
  absolute: z.string().optional().describe(
    "ISO-8601 absolute notification time",
  ),
  offsetSeconds: z.number().finite().optional().describe(
    "Seconds relative to the due date. Negative means before.",
  ),
});

const BatchOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("create"),
    name: z.string().min(1).meta({ data: true }).describe("Reminder title"),
    list: z.string().optional().describe(
      "List name or id. Omit to use defaultList.",
    ),
    body: z.string().meta({ data: true }).optional().describe("Notes"),
    dueDate: z.string().optional().describe(
      "YYYY-MM-DD or an ISO-8601 date-time",
    ),
    remindAt: z.string().optional().describe("One absolute notification"),
    alarms: z.array(AlarmArgSchema).optional().describe(
      "Notifications. Replaces every alarm.",
    ),
    priority: PrioritySchema.optional().describe("none, low, medium, or high"),
  }),
  z.object({
    op: z.literal("update"),
    id: z.string().min(1).describe("Reminder id, or an x-apple-reminder:// id"),
    list: z.string().optional().describe("Move the reminder to this list"),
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
      "ISO-8601 notification. An empty string clears every alarm.",
    ),
    alarms: z.array(AlarmArgSchema).optional().describe(
      "Replacement notifications. An empty array clears every alarm.",
    ),
    priority: PrioritySchema.optional().describe("none, low, medium, or high"),
  }),
  z.object({
    op: z.literal("complete"),
    id: z.string().min(1).describe("Reminder id, or an x-apple-reminder:// id"),
    completed: z.boolean().optional().describe(
      "Set false to mark the reminder open",
    ),
  }),
  z.object({
    op: z.literal("delete"),
    id: z.string().min(1).describe("Reminder id, or an x-apple-reminder:// id"),
  }),
]);

const BatchResultSchema = z.object({
  index: z.number().int().nonnegative(),
  ok: z.boolean(),
  op: z.enum(["create", "update", "complete", "delete"]),
  reminder: z.unknown().optional(),
  id: z.string().optional(),
  error: z.string().optional(),
});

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
  alarms: z.array(AlarmSchema),
  recurrence: z.array(RecurrenceSchema),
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
type AlarmArg = z.infer<typeof AlarmArgSchema>;
type AlarmPayload = z.infer<typeof AlarmSchema>;
type BatchOp = z.infer<typeof BatchOpSchema>;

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
  omittedIds?: unknown;
  listId?: unknown;
  results?: unknown;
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
    throw new Error(AUTOMATION);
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

function alarmPayload(alarm: AlarmArg): AlarmPayload {
  const hasAbsolute = alarm.absolute !== undefined && alarm.absolute !== "";
  const hasOffset = alarm.offsetSeconds !== undefined;
  if (hasAbsolute === hasOffset) {
    throw new Error("An alarm needs an absolute time or an offset in seconds");
  }
  if (hasAbsolute) {
    return {
      absolute: parseRemindAt(alarm.absolute ?? ""),
      offsetSeconds: null,
    };
  }
  return { absolute: null, offsetSeconds: alarm.offsetSeconds ?? null };
}

function notificationRequest(
  remindAt: string | undefined,
  alarms: AlarmArg[] | undefined,
  clearing: boolean,
): { remindAt?: string | null; alarms?: AlarmPayload[] | null } {
  if (remindAt !== undefined && alarms !== undefined) {
    throw new Error("Pass remindAt or alarms, not both");
  }
  if (alarms !== undefined) {
    if (alarms.length === 0) return clearing ? { alarms: null } : {};
    return { alarms: alarms.map(alarmPayload) };
  }
  const when = remindField(remindAt);
  if (when === null && !clearing) {
    throw new Error("remindAt must be an ISO-8601 date-time (got )");
  }
  if (when === undefined) return {};
  return { remindAt: when };
}

function batchOperation(op: BatchOp, ctx: Ctx): BridgeRequest {
  if (op.op === "create") {
    if (!op.name.trim()) throw new Error("name cannot be empty");
    const request: BridgeRequest = {
      op: "create",
      name: op.name,
      priority: op.priority ?? "none",
    };
    const list = chosenList(op.list, ctx.globalArgs.defaultList);
    if (list) request.list = list;
    if (op.body !== undefined) request.body = op.body;
    const due = dueField(op.dueDate);
    if (due === null) throw invalidDue("");
    if (due) request.due = due;
    Object.assign(request, notificationRequest(op.remindAt, op.alarms, false));
    return request;
  }
  if (op.op === "update") {
    const request: BridgeRequest = {
      op: "update",
      id: normalizeReminderId(op.id),
    };
    if (op.list !== undefined) {
      const destination = chosenList(op.list, undefined);
      if (!destination) throw new Error("list cannot be empty");
      request.list = destination;
    }
    if (op.name !== undefined) {
      if (!op.name.trim()) throw new Error("name cannot be empty");
      request.name = op.name;
    }
    if (op.body !== undefined) request.body = op.body;
    const due = dueField(op.dueDate);
    if (due !== undefined) request.due = due;
    Object.assign(request, notificationRequest(op.remindAt, op.alarms, true));
    if (op.priority !== undefined) request.priority = op.priority;
    const changes = [
      "name",
      "body",
      "due",
      "remindAt",
      "alarms",
      "priority",
      "list",
    ].filter((key) => key in request);
    if (changes.length === 0) {
      throw new Error(
        "update needs a name, list, body, priority, dueDate, remindAt, or alarms",
      );
    }
    return request;
  }
  if (op.op === "complete") {
    return {
      op: "complete",
      id: normalizeReminderId(op.id),
      completed: op.completed ?? true,
    };
  }
  return { op: "delete", id: normalizeReminderId(op.id) };
}

function expectBatch(value: unknown): Array<z.infer<typeof BatchResultSchema>> {
  const parsed = z.array(BatchResultSchema).safeParse(value);
  if (!parsed.success) throw unexpected("batch", parsed.error);
  return parsed.data;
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

function unexpected(kind: string, error: z.ZodError): Error {
  const detail = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : kind;
    return `${path}: ${issue.message}`;
  }).join("; ");
  return new Error(`Reminders helper returned unexpected ${kind} (${detail})`);
}

function expectLists(value: unknown, fetchedAt: string): ListRecord[] {
  const parsed = z.array(BridgeList).safeParse(value);
  if (!parsed.success) throw unexpected("lists", parsed.error);
  return parsed.data.map((list) => ({
    ...list,
    id: canonicalId(list.id),
    fetchedAt,
  }));
}

function expectReminders(value: unknown, fetchedAt: string): ReminderRecord[] {
  const parsed = z.array(BridgeReminder).safeParse(value);
  if (!parsed.success) throw unexpected("reminders", parsed.error);
  return parsed.data.map((reminder) => ({
    ...reminder,
    id: canonicalId(reminder.id),
    listId: canonicalId(reminder.listId),
    fetchedAt,
  }));
}

function expectReminder(value: unknown, fetchedAt: string): ReminderRecord {
  const parsed = BridgeReminder.safeParse(value);
  if (!parsed.success) throw unexpected("reminder", parsed.error);
  return {
    ...parsed.data,
    id: canonicalId(parsed.data.id),
    listId: canonicalId(parsed.data.listId),
    fetchedAt,
  };
}

function expectIdList(value: unknown): string[] {
  if (value === undefined) return [];
  const parsed = z.array(z.string().min(1)).safeParse(value);
  if (!parsed.success) throw unexpected("ids", parsed.error);
  return parsed.data;
}

function canonicalId(id: string): string {
  const trimmed = id.trim().replace(/^x-apple-reminder:\/\//i, "");
  return UUID.test(trimmed) ? trimmed.toUpperCase() : trimmed;
}

function reminderName(id: string): string {
  return `reminder-${canonicalId(id)}`;
}

function listResourceName(id: string): string {
  return `list-${canonicalId(id)}`;
}

function sameId(left: unknown, right: string): boolean {
  return typeof left === "string" && canonicalId(left) === canonicalId(right);
}

function scopedListId(
  requested: string | undefined,
  value: unknown,
): string | undefined {
  if (requested === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("Reminders helper did not identify the list");
  }
  return value.trim();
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
    if (list !== undefined && !sameId(attributes.listId, list)) continue;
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
    const name = listResourceName(list.id);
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
  omittedIds: string[] = [],
): Promise<Array<{ name: string }>> {
  const previous = await stored(ctx, "reminder");
  const seen = new Set<string>();
  const handles = [];
  for (const reminder of reminders) {
    const name = reminderName(reminder.id);
    seen.add(name);
    handles.push(await ctx.writeResource("reminder", name, reminder));
  }
  for (const id of omittedIds) seen.add(reminderName(id));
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
  version: "2026.12.16.17",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.16.2",
      description: "Format the test file. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.3",
      description:
        "Read timed due dates in the reminder's time zone. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.4",
      description:
        "Keep completed reminders that an open-only read filters out. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.5",
      description:
        "Match stale reminders by the resolved list id. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.6",
      description:
        "Record every alarm as an absolute time or a relative offset. globalArguments are unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.7",
      description:
        "Refuse write-only Reminders access before reading. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.8",
      description:
        "Describe defaultList as the create fallback. The argument itself is unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.9",
      description:
        "Name the field when helper JSON does not match the schema. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.10",
      description:
        "Store reminder and list ids in uppercase. globalArguments are unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.11",
      description:
        "Reject a calendar event id before update, complete, or delete. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.12",
      description:
        "Reject a blank reminder title in create before calling Reminders. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.13",
      description:
        "Point an Apple Events denial at Automation settings. No schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.14",
      description:
        "Let update move a reminder to another list. globalArguments are unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.15",
      description:
        "Record recurrence frequency and interval. globalArguments are unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.16",
      description:
        "Add a batch method for up to 100 reminder changes. globalArguments are unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.17",
      description:
        "Accept the behavior-spelling warning. globalArguments are unchanged.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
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
        "Pass list to read one list; otherwise every list is read. " +
        "Completed reminders left out of an open-only read stay stored. Drops stored reminders from that scope that Reminders no longer has.",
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
        const omittedIds = expectIdList(result.omittedIds);
        const scope = scopedListId(list, result.listId);
        ctx.logger?.info("Recorded {count} reminder(s)", {
          count: reminders.length,
        });
        return {
          dataHandles: await writeReminders(ctx, reminders, scope, omittedIds),
        };
      },
    },
    sync: {
      description:
        "Record every Reminders list and the reminders in scope. Open reminders only, unless includeCompleted is set. " +
        "Drops stored lists that no longer exist. Completed reminders left out of an open-only read stay stored. " +
        "Drops stored reminders in scope that Reminders no longer has.",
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
        const omittedIds = expectIdList(result.omittedIds);
        const scope = scopedListId(list, result.listId);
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
            ...await writeReminders(ctx, reminders, scope, omittedIds),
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
          reminderName(reminder.id),
          reminder,
        );
        return { dataHandles: [handle] };
      },
    },
    create: {
      description:
        "Add a reminder. dueDate is YYYY-MM-DD for an all-day deadline, or an ISO-8601 date-time when it has a time. " +
        "remindAt sets one absolute notification. alarms is the full list of absolute times and relative offsets. " +
        "Pass one of them. priority is none, low, medium, or high.",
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
          "ISO-8601 date-time for one absolute notification. Replaces every alarm.",
        ),
        alarms: z.array(AlarmArgSchema).optional().describe(
          "Notifications to set. Each entry is an absolute time or an offset in seconds. Replaces every alarm.",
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
          alarms?: AlarmArg[];
          priority?: Priority;
        } & WithBridge,
        ctx: Ctx,
      ) => {
        if (!args.name.trim()) throw new Error("name cannot be empty");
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
        Object.assign(
          request,
          notificationRequest(args.remindAt, args.alarms, false),
        );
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
          reminderName(reminder.id),
          reminder,
        );
        return { dataHandles: [handle] };
      },
    },
    update: {
      description:
        "Change a reminder's name, notes, priority, due date, or notifications. " +
        "An empty dueDate, remindAt, alarms, or body clears that field. " +
        "remindAt and alarms each replace the whole alarm list. list moves the reminder.",
      arguments: z.object({
        id: z.string().min(1).describe(
          "Reminder id, or an x-apple-reminder:// id",
        ),
        list: z.string().optional().describe(
          "Move the reminder to this list name or id",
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
          "ISO-8601 notification time. An empty string clears every alarm.",
        ),
        alarms: z.array(AlarmArgSchema).optional().describe(
          "Replacement notifications. An empty array clears every alarm.",
        ),
        priority: PrioritySchema.optional().describe(
          "none, low, medium, or high",
        ),
      }),
      execute: async (
        args: {
          id: string;
          list?: string;
          name?: string;
          body?: string;
          dueDate?: string;
          remindAt?: string;
          alarms?: AlarmArg[];
          priority?: Priority;
        } & WithBridge,
        ctx: Ctx,
      ) => {
        const request: BridgeRequest = {
          op: "update",
          id: normalizeReminderId(args.id),
        };
        if (args.list !== undefined) {
          const destination = chosenList(args.list, undefined);
          if (!destination) throw new Error("list cannot be empty");
          request.list = destination;
        }
        if (args.name !== undefined) {
          if (!args.name.trim()) throw new Error("name cannot be empty");
          request.name = args.name;
        }
        if (args.body !== undefined) request.body = args.body;
        const due = dueField(args.dueDate);
        if (due !== undefined) request.due = due;
        Object.assign(
          request,
          notificationRequest(args.remindAt, args.alarms, true),
        );
        if (args.priority !== undefined) request.priority = args.priority;
        const changes = [
          "name",
          "body",
          "due",
          "remindAt",
          "alarms",
          "priority",
          "list",
        ]
          .filter((
            key,
          ) => key in request);
        if (changes.length === 0) {
          throw new Error(
            "update needs a name, list, body, priority, dueDate, remindAt, or alarms",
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
          reminderName(reminder.id),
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
          reminderName(reminder.id),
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
        await ctx.deleteResource?.(reminderName(deleted));
        ctx.logger?.info("Deleted a reminder");
        return { dataHandles: [] };
      },
    },
    batch: {
      description:
        "Create, update, complete, or delete up to 100 reminders in one pass. " +
        "Stops at the first failure. Earlier operations are already saved in Reminders and recorded here.",
      arguments: z.object({
        operations: z.array(BatchOpSchema).min(1).max(100).describe(
          "Ordered reminder operations. Each op is create, update, complete, or delete.",
        ),
      }),
      execute: async (
        args: { operations: BatchOp[] } & WithBridge,
        ctx: Ctx,
      ) => {
        const operations = args.operations.map((op, index) => {
          try {
            return batchOperation(op, ctx);
          } catch (error) {
            const message = error instanceof Error
              ? error.message
              : "Reminders failed";
            throw new Error(`Operation ${index} failed: ${message}`);
          }
        });
        const result = await bridgeFor(args, ctx)({ op: "batch", operations });
        const items = expectBatch(result.results);
        const fetchedAt = new Date().toISOString();
        const handles = [];
        for (const item of items) {
          if (!item.ok) {
            throw new Error(
              `Operation ${item.index} failed: ${
                item.error ?? "Reminders failed"
              }`,
            );
          }
          if (item.op === "delete") {
            if (!item.id) {
              throw new Error(
                `Operation ${item.index} failed: missing reminder id`,
              );
            }
            await ctx.deleteResource?.(reminderName(item.id));
            continue;
          }
          const reminder = expectReminder(item.reminder, fetchedAt);
          handles.push(
            await ctx.writeResource(
              "reminder",
              reminderName(reminder.id),
              reminder,
            ),
          );
        }
        ctx.logger?.info("Applied {count} reminder operation(s)", {
          count: items.length,
        });
        return { dataHandles: handles };
      },
    },
  },
};
