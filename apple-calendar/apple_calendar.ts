/**
 * Read and update Apple Calendar on the Mac this process is running on.
 *
 * EventKit is the supported calendar API, and it is only reachable from a
 * native binary. The first call compiles the bundled Swift helper with the system
 * `swiftc`, signs it, and keeps the app under `~/Library/Caches`. Later calls
 * reuse it until the helper source changes. macOS then asks for full Calendar
 * access for "Swamp Apple Calendar". A bare executable cannot present that
 * panel, so the helper is launched as an app.
 *
 * No password is stored. Event titles, notes, locations, and attendee
 * addresses are written into swamp data because that is the calendar.
 *
 * @module
 */
import { z } from "npm:zod@4.1.12";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_MS = 400 * 24 * 60 * 60 * 1000;
const BUNDLE_ID = "com.jamesakeech.swamp.apple-calendar";

const ACCESS_HINT =
  "Open System Settings → Privacy & Security → Calendars and turn on full access for Swamp Apple Calendar. If that name is not listed, enable the app that launched swamp (Terminal or Cursor), then run the command again.";

/** Arguments shared by every method. None of them are secrets. */
const GlobalArgsSchema = z.object({
  timeZone: z.string().min(1).optional().describe(
    "IANA time zone for default windows and for the times of new events. Defaults to this Mac's zone.",
  ),
  swiftc: z.string().min(1).default("/usr/bin/swiftc").describe(
    "swiftc used the first time the EventKit helper is compiled. Xcode or the Command Line Tools provide it.",
  ),
  helperBinary: z.string().min(1).optional().describe(
    "Path to an already built helper binary, or a .app bundle. When set, the extension does not compile one.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const AttendeeSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  status: z.string(),
  role: z.string(),
  type: z.string(),
  currentUser: z.boolean(),
});

const HelperEventSchema = z.object({
  id: z.string(),
  eventId: z.string().nullable(),
  calendarId: z.string(),
  calendarTitle: z.string(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  allDay: z.boolean(),
  timeZone: z.string().nullable(),
  location: z.string().nullable(),
  notes: z.string().nullable(),
  notesTruncated: z.boolean(),
  url: z.string().nullable(),
  availability: z.string(),
  status: z.string(),
  recurring: z.boolean(),
  recurrence: z.string().nullable(),
  occurrenceStart: z.string().nullable(),
  detached: z.boolean(),
  writable: z.boolean(),
  attendeesTruncated: z.boolean(),
  attendees: z.array(AttendeeSchema),
});

const EventSchema = HelperEventSchema.extend({
  fetchedAt: z.string(),
});

const CalendarSchema = z.object({
  id: z.string(),
  title: z.string(),
  source: z.string(),
  sourceType: z.string(),
  type: z.string(),
  writable: z.boolean(),
  subscribed: z.boolean(),
  immutable: z.boolean(),
  isDefault: z.boolean(),
  color: z.string().nullable(),
});

const CalendarsSchema = z.object({
  count: z.number(),
  calendars: z.array(CalendarSchema),
  fetchedAt: z.string(),
});

const EventsSchema = z.object({
  start: z.string(),
  end: z.string(),
  calendar: z.string().nullable(),
  query: z.string().nullable(),
  count: z.number(),
  truncated: z.boolean(),
  events: z.array(EventSchema),
  fetchedAt: z.string(),
});

const AccessSchema = z.object({
  authorization: z.string(),
  fullAccess: z.boolean(),
  checkedAt: z.string(),
});

const ChangeSchema = z.object({
  action: z.enum(["create", "update", "delete"]),
  deleted: z.boolean(),
  notFound: z.boolean(),
  event: EventSchema.nullable(),
  fetchedAt: z.string(),
});

const ListEventsArgs = z.object({
  start: z.string().min(1).optional().describe(
    "Window start, ISO-8601 or YYYY-MM-DD. Defaults to the start of today in timeZone.",
  ),
  end: z.string().min(1).optional().describe(
    "Window end, exclusive. ISO-8601 or YYYY-MM-DD. Defaults to seven days after start.",
  ),
  calendar: z.string().min(1).optional().describe(
    "Calendar title or calendar id. Omit to search every calendar.",
  ),
  query: z.string().min(1).optional().describe(
    "Case-insensitive match against title, location, and notes.",
  ),
  limit: z.number().int().min(1).max(1000).default(200).describe(
    "Maximum events to return. A full page sets truncated.",
  ),
  includeCanceled: z.boolean().default(true).describe(
    "Include events whose status is canceled.",
  ),
});

const GetEventArgs = z.object({
  id: z.string().min(1).describe(
    "calendarItemIdentifier, or an eventIdentifier for one occurrence.",
  ),
});

const CreateEventArgs = z.object({
  title: z.string().min(1).max(500).describe("Event title."),
  start: z.string().min(1).describe(
    "Start, ISO-8601, or YYYY-MM-DD when the event is all-day.",
  ),
  end: z.string().min(1).describe(
    "End, exclusive. ISO-8601, or YYYY-MM-DD for an all-day event.",
  ),
  allDay: z.boolean().default(false).describe(
    "Store the event as all-day. Also implied when start and end are both YYYY-MM-DD.",
  ),
  calendar: z.string().min(1).optional().describe(
    "Calendar title or id. Defaults to the Calendar app's default calendar.",
  ),
  location: z.string().max(10_000).optional().describe("Location."),
  notes: z.string().max(20_000).optional().describe("Notes."),
  url: z.string().optional().describe("http or https link."),
  availability: z.enum(["busy", "free", "tentative", "unavailable"]).optional()
    .describe("Free/busy value, when the calendar supports it."),
});

const UpdateEventArgs = z.object({
  id: z.string().min(1).describe(
    "calendarItemIdentifier, or an eventIdentifier for one occurrence.",
  ),
  span: z.enum(["this", "future"]).default("this").describe(
    "For a repeating event, change this occurrence or this and future ones.",
  ),
  title: z.string().min(1).max(500).optional().describe("Replacement title."),
  start: z.string().min(1).optional().describe("Replacement start."),
  end: z.string().min(1).optional().describe("Replacement end."),
  allDay: z.boolean().optional().describe(
    "Set or clear all-day. Pass start and end together with this.",
  ),
  calendar: z.string().min(1).optional().describe(
    "Move the event to this calendar title or id.",
  ),
  location: z.string().max(10_000).nullable().optional().describe(
    "Replacement location. Null clears it.",
  ),
  notes: z.string().max(20_000).nullable().optional().describe(
    "Replacement notes. Null clears them.",
  ),
  url: z.string().nullable().optional().describe(
    "Replacement http or https link. Null clears it.",
  ),
  availability: z.enum(["busy", "free", "tentative", "unavailable"]).optional()
    .describe("Replacement free/busy value."),
});

const DeleteEventArgs = z.object({
  id: z.string().min(1).describe(
    "calendarItemIdentifier, or an eventIdentifier for one occurrence.",
  ),
  span: z.enum(["this", "future"]).default("this").describe(
    "For a repeating event, delete this occurrence or this and future ones.",
  ),
});

type Logger = {
  info: (msg: string, props?: Record<string, unknown>) => void;
  warning?: (msg: string, props?: Record<string, unknown>) => void;
};

type DataHandle = { name: string };

type ExecContext = {
  globalArgs: GlobalArgs;
  logger?: Logger;
  extensionFile?: (path: string) => string;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<DataHandle>;
  deleteResource?: (name: string) => Promise<void>;
};

type HelperRequest = Record<string, unknown>;

type BehaviorOptions = {
  run?: (
    request: HelperRequest,
    ctx: ExecContext,
  ) => Promise<unknown> | unknown;
  now?: () => Date;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
  } catch {
    throw new Error(`Unknown time zone "${timeZone}".`);
  }
}

function zoneFrom(globalArgs: GlobalArgs): string {
  const zone = globalArgs.timeZone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  assertTimeZone(zone);
  return zone;
}

function formatYmd(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  const asUTC = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(hour),
    Number(map.minute),
    Number(map.second),
  );
  return asUTC - date.getTime();
}

function zonedMidnight(ymd: string, timeZone: string): Date {
  const [year, month, day] = ymd.split("-").map(Number);
  let utc = Date.UTC(year, month - 1, day);
  for (let attempt = 0; attempt < 4; attempt++) {
    const next = Date.UTC(year, month - 1, day) -
      timeZoneOffsetMs(new Date(utc), timeZone);
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

function startOfZonedDay(now: Date, timeZone: string): Date {
  return zonedMidnight(formatYmd(now, timeZone), timeZone);
}

function addCalendarDays(dayStart: Date, days: number, timeZone: string): Date {
  const [year, month, day] = formatYmd(dayStart, timeZone).split("-").map(
    Number,
  );
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return zonedMidnight(shifted.toISOString().slice(0, 10), timeZone);
}

function toInstant(value: string, timeZone: string, label: string): Date {
  if (DAY.test(value)) return zonedMidnight(value, timeZone);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${label} must be an ISO-8601 date-time or YYYY-MM-DD.`);
  }
  return date;
}

function assertOrdered(
  start: string,
  end: string,
  timeZone: string,
): void {
  const startDate = toInstant(start, timeZone, "start");
  const endDate = toInstant(end, timeZone, "end");
  if (endDate.getTime() <= startDate.getTime()) {
    throw new Error("end must be after start.");
  }
  if (endDate.getTime() - startDate.getTime() > MAX_SPAN_MS) {
    throw new Error("The window is longer than 400 days.");
  }
}

function assertSameDateStyle(start: string, end: string): void {
  if (DAY.test(start) !== DAY.test(end)) {
    throw new Error(
      "Use YYYY-MM-DD for both start and end, or a time for both.",
    );
  }
}

function asAllDayDate(value: string, timeZone: string): string {
  if (DAY.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`"${value}" is not an ISO-8601 date-time.`);
  }
  return formatYmd(date, timeZone);
}

function assertHttpUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("url must be an http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("url must be an http or https URL.");
  }
}

function eventInstanceName(id: string): string {
  const clean = id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_")
    .slice(0, 120);
  return `event-${clean || "unknown"}`;
}

function changeInstanceName(id: string): string {
  return `change-${eventInstanceName(id).slice("event-".length)}`;
}

function readHelperPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(
      "EventKit helper returned a response that is not a JSON object.",
    );
  }
  const body = payload as Record<string, unknown>;
  if (body.ok !== true) {
    const message = typeof body.message === "string"
      ? body.message
      : "EventKit helper failed.";
    throw new Error(message);
  }
  return body;
}

function stampEvent(
  raw: unknown,
  fetchedAt: string,
): z.infer<typeof EventSchema> {
  const parsed = HelperEventSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `EventKit helper returned an unexpected event: ${
        parsed.error.issues[0]?.message ?? "invalid"
      }`,
    );
  }
  return { ...parsed.data, fetchedAt };
}

function swiftArch(): string {
  switch (Deno.build.arch) {
    case "aarch64":
      return "arm64";
    case "x86_64":
      return "x86_64";
    default:
      throw new Error(
        `@jamesakeech/apple-calendar does not run on ${Deno.build.arch}.`,
      );
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function compileHelperApp(ctx: ExecContext): Promise<string> {
  if (Deno.build.os !== "darwin") {
    throw new Error("@jamesakeech/apple-calendar requires macOS.");
  }
  if (!ctx.extensionFile) {
    throw new Error(
      "swamp did not provide the helper source. Load this extension with swamp extension source add, or pull it.",
    );
  }
  const source = await Deno.readTextFile(
    ctx.extensionFile("helper/main.swift.txt"),
  );
  const plist = await Deno.readTextFile(
    ctx.extensionFile("helper/Info.plist.txt"),
  );
  const hash = (await sha256(`${source}\n${plist}`)).slice(0, 16);
  const home = Deno.env.get("HOME");
  if (!home) {
    throw new Error(
      "HOME is not set, so the EventKit helper cannot be cached.",
    );
  }
  const app =
    `${home}/Library/Caches/jamesakeech-apple-calendar/${hash}/Swamp Apple Calendar.app`;
  const binary = `${app}/Contents/MacOS/apple-calendar-helper`;
  try {
    if ((await Deno.stat(binary)).isFile) return app;
  } catch {
    // Compile on first use and whenever the helper source changes.
  }
  await Deno.mkdir(`${app}/Contents/MacOS`, { recursive: true });
  const sourcePath = `${app}/Contents/MacOS/main.swift`;
  const plistPath = `${app}/Contents/Info.plist`;
  await Deno.writeTextFile(sourcePath, source);
  await Deno.writeTextFile(plistPath, plist);
  // EventKit is a native framework. The helper is an app so macOS can show
  // the Calendar permission panel; a bare executable is denied without one.
  // swamp-quality-ignore deno-command
  const compiled = await new Deno.Command(ctx.globalArgs.swiftc, {
    args: [
      "-swift-version",
      "5",
      "-O",
      "-target",
      `${swiftArch()}-apple-macosx14.0`,
      "-framework",
      "EventKit",
      "-framework",
      "Foundation",
      "-framework",
      "AppKit",
      "-Xlinker",
      "-sectcreate",
      "-Xlinker",
      "__TEXT",
      "-Xlinker",
      "__info_plist",
      "-Xlinker",
      plistPath,
      "-o",
      binary,
      sourcePath,
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (compiled.code !== 0) {
    const detail = new TextDecoder().decode(compiled.stderr).trim();
    throw new Error(
      `Could not compile the EventKit helper with ${ctx.globalArgs.swiftc}. ${
        detail.slice(0, 1500)
      }`,
    );
  }
  // Ad-hoc signature gives the helper a stable identity for Calendar permission.
  // swamp-quality-ignore deno-command
  const signed = await new Deno.Command("codesign", {
    args: ["--force", "--deep", "--sign", "-", "--identifier", BUNDLE_ID, app],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (signed.code !== 0) {
    const detail = new TextDecoder().decode(signed.stderr).trim();
    throw new Error(
      `Could not sign the EventKit helper. ${detail.slice(0, 800)}`,
    );
  }
  return app;
}

function parseHelperOutput(
  stdout: string,
  stderr: string,
  code: number,
): unknown {
  const text = stdout.trim();
  if (!text) {
    throw new Error(
      `EventKit helper exited ${code} with no output.${
        stderr ? ` ${stderr.slice(0, 500)}` : ""
      }`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `EventKit helper returned non-JSON output: ${text.slice(0, 300)}`,
    );
  }
}

async function runBinary(
  binary: string,
  request: HelperRequest,
): Promise<unknown> {
  // Direct helper override. No shell; the path is the executable.
  // swamp-quality-ignore deno-command
  const proc = new Deno.Command(binary, {
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
    signal: AbortSignal.timeout(190_000),
  }).spawn();
  const writer = proc.stdin.getWriter();
  await writer.write(new TextEncoder().encode(JSON.stringify(request)));
  await writer.close();
  const result = await proc.output();
  return parseHelperOutput(
    new TextDecoder().decode(result.stdout),
    new TextDecoder().decode(result.stderr).trim(),
    result.code,
  );
}

async function runApp(app: string, request: HelperRequest): Promise<unknown> {
  const req = await Deno.makeTempFile({
    prefix: "apple-cal-",
    suffix: ".json",
  });
  const resp = await Deno.makeTempFile({
    prefix: "apple-cal-",
    suffix: ".json",
  });
  try {
    await Deno.writeTextFile(req, JSON.stringify(request));
    await Deno.writeTextFile(resp, "");
    // `open -W` keeps the Calendar panel in the user session until the app exits.
    // swamp-quality-ignore deno-command
    const result = await new Deno.Command("open", {
      args: [
        "-W",
        "-n",
        app,
        "--args",
        "--request",
        req,
        "--response",
        resp,
      ],
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(190_000),
    }).output();
    const body = (await Deno.readTextFile(resp)).trim();
    return parseHelperOutput(
      body,
      new TextDecoder().decode(result.stderr).trim(),
      result.code,
    );
  } finally {
    await Deno.remove(req).catch(() => {});
    await Deno.remove(resp).catch(() => {});
  }
}

async function runEventKit(
  request: HelperRequest,
  ctx: ExecContext,
): Promise<unknown> {
  try {
    const override = ctx.globalArgs.helperBinary;
    if (override && !override.endsWith(".app")) {
      return await runBinary(override, request);
    }
    const app = override ?? await compileHelperApp(ctx);
    return await runApp(app, request);
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(`Timed out waiting for Calendar. ${ACCESS_HINT}`);
    }
    throw error;
  }
}

/**
 * Build the Apple Calendar behavior.
 *
 * `run` replaces the EventKit helper. Tests use it so they never compile a
 * binary or touch Calendar. `now` replaces the clock used for the default
 * seven-day window.
 */
export function createAppleCalendarBehavior(options: BehaviorOptions = {}) {
  const run = options.run ?? runEventKit;
  const now = options.now ?? (() => new Date());

  async function call(
    request: HelperRequest,
    ctx: ExecContext,
  ): Promise<Record<string, unknown>> {
    return readHelperPayload(await run(request, ctx));
  }

  return {
    type: "@jamesakeech/apple-calendar",
    version: "2026.12.16.1",
    globalArguments: GlobalArgsSchema,
    resources: {
      access: {
        description: "Whether this Mac has granted full Calendar access",
        schema: AccessSchema,
        lifetime: "infinite",
        garbageCollection: 5,
      },
      calendars: {
        description: "Calendars EventKit can see on this Mac",
        schema: CalendarsSchema,
        lifetime: "infinite",
        garbageCollection: 5,
      },
      events: {
        description: "Events in the most recent list_events window",
        schema: EventsSchema,
        lifetime: "infinite",
        garbageCollection: 5,
      },
      event: {
        description: "One event fetched, created, or updated",
        schema: EventSchema,
        lifetime: "infinite",
        garbageCollection: 10,
      },
      change: {
        description: "Result of creating, updating, or deleting an event",
        schema: ChangeSchema,
        lifetime: "infinite",
        garbageCollection: 10,
      },
    },
    checks: {
      macos: {
        description:
          "Apple Calendar changes run on macOS, where EventKit exists",
        labels: ["policy"],
        appliesTo: ["create_event", "update_event", "delete_event"],
        execute: async (context: { globalArgs: GlobalArgs }) => {
          if (Deno.build.os !== "darwin") {
            return {
              pass: false,
              errors: ["@jamesakeech/apple-calendar requires macOS."],
            };
          }
          const binary = context.globalArgs.helperBinary;
          if (binary) {
            try {
              await Deno.stat(binary);
            } catch {
              return {
                pass: false,
                errors: [`helperBinary was not found at ${binary}.`],
              };
            }
          }
          return { pass: true };
        },
      },
    },
    methods: {
      status: {
        description:
          "Report Calendar authorization. Does not prompt. fullAccess is false until macOS has granted this helper access.",
        kind: "read",
        arguments: z.object({}),
        outputSpec: [{
          name: "access",
          type: "resource",
          description: "Current Calendar authorization",
        }],
        execute: async (
          _input: Record<string, never>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          ctx.logger?.info("Checking Calendar authorization");
          const body = await call({ command: "status" }, ctx);
          const checkedAt = new Date().toISOString();
          const access = AccessSchema.parse({
            authorization: body.authorization,
            fullAccess: body.fullAccess,
            checkedAt,
          });
          ctx.logger?.info("Calendar authorization is {authorization}", {
            authorization: access.authorization,
          });
          const handle = await ctx.writeResource(
            "access",
            "access",
            asRecord(access),
          );
          return { dataHandles: [handle] };
        },
      },
      list_calendars: {
        description:
          "List event calendars on this Mac, including which one is the default and which can be modified. Prompts for Calendar access the first time.",
        kind: "list",
        arguments: z.object({}),
        outputSpec: [{
          name: "calendars",
          type: "resource",
          description: "Calendars visible to EventKit",
        }],
        execute: async (
          _input: Record<string, never>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          ctx.logger?.info("Listing calendars");
          const body = await call({ command: "list_calendars" }, ctx);
          const fetchedAt = new Date().toISOString();
          const record = CalendarsSchema.parse({
            count: Array.isArray(body.calendars) ? body.calendars.length : 0,
            calendars: body.calendars,
            fetchedAt,
          });
          ctx.logger?.info("Listed {count} calendar(s)", {
            count: record.count,
          });
          const handle = await ctx.writeResource(
            "calendars",
            "calendars",
            asRecord(record),
          );
          return { dataHandles: [handle] };
        },
      },
      list_events: {
        description:
          "List events in a window. Defaults to the next seven local days. Events that overlap the window are included. The end is exclusive.",
        kind: "list",
        arguments: ListEventsArgs,
        outputSpec: [{
          name: "events",
          type: "resource",
          description: "Events in the requested window",
        }],
        execute: async (
          input: z.input<typeof ListEventsArgs>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          const args = ListEventsArgs.parse(input);
          ctx.logger?.info("Listing events");
          const zone = zoneFrom(ctx.globalArgs);
          if ((args.start === undefined) !== (args.end === undefined)) {
            throw new Error(
              "Pass both start and end, or neither to use the next 7 days.",
            );
          }
          let start: string;
          let end: string;
          if (args.start === undefined || args.end === undefined) {
            const today = startOfZonedDay(now(), zone);
            start = today.toISOString();
            end = addCalendarDays(today, 7, zone).toISOString();
          } else {
            assertSameDateStyle(args.start, args.end);
            assertOrdered(args.start, args.end, zone);
            start = toInstant(args.start, zone, "start").toISOString();
            end = toInstant(args.end, zone, "end").toISOString();
          }
          const request: HelperRequest = {
            command: "list_events",
            start,
            end,
            limit: args.limit,
            includeCanceled: args.includeCanceled,
            timeZone: zone,
          };
          if (args.calendar) request.calendar = args.calendar;
          if (args.query) request.query = args.query;
          const body = await call(request, ctx);
          const fetchedAt = new Date().toISOString();
          const rawEvents = Array.isArray(body.events) ? body.events : [];
          const events = rawEvents.map((event) => stampEvent(event, fetchedAt));
          const record = EventsSchema.parse({
            start,
            end,
            calendar: args.calendar ?? null,
            query: args.query ?? null,
            count: events.length,
            truncated: body.truncated === true,
            events,
            fetchedAt,
          });
          ctx.logger?.info("Listed {count} event(s)", { count: record.count });
          const handle = await ctx.writeResource(
            "events",
            "events",
            asRecord(record),
          );
          return { dataHandles: [handle] };
        },
      },
      get_event: {
        description:
          "Read one event by its calendar item id, or by an event id when the id names one occurrence of a repeating event.",
        kind: "read",
        arguments: GetEventArgs,
        outputSpec: [{
          name: "event",
          type: "resource",
          description: "The requested event",
        }],
        execute: async (
          input: z.input<typeof GetEventArgs>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          const args = GetEventArgs.parse(input);
          ctx.logger?.info("Reading an event");
          const body = await call({
            command: "get_event",
            id: args.id,
            timeZone: zoneFrom(ctx.globalArgs),
          }, ctx);
          const event = stampEvent(body.event, new Date().toISOString());
          ctx.logger?.info("Read an event from {calendar}", {
            calendar: event.calendarTitle,
          });
          const handle = await ctx.writeResource(
            "event",
            eventInstanceName(event.id),
            asRecord(event),
          );
          return { dataHandles: [handle] };
        },
      },
      create_event: {
        description:
          "Add an event. All-day events use YYYY-MM-DD start and end; the end date is exclusive. A timed event uses ISO-8601 times.",
        arguments: CreateEventArgs,
        outputSpec: [
          {
            name: "event",
            type: "resource",
            description: "The created event",
          },
          {
            name: "change",
            type: "resource",
            description: "Create result",
          },
        ],
        execute: async (
          input: z.input<typeof CreateEventArgs>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          const args = CreateEventArgs.parse(input);
          ctx.logger?.info("Creating an event");
          const zone = zoneFrom(ctx.globalArgs);
          assertSameDateStyle(args.start, args.end);
          const allDay = args.allDay ||
            (DAY.test(args.start) && DAY.test(args.end));
          assertOrdered(args.start, args.end, zone);
          if (args.url) assertHttpUrl(args.url);
          const request: HelperRequest = {
            command: "create_event",
            title: args.title,
            start: allDay ? asAllDayDate(args.start, zone) : args.start,
            end: allDay ? asAllDayDate(args.end, zone) : args.end,
            allDay,
            timeZone: zone,
          };
          if (args.calendar) request.calendar = args.calendar;
          if (args.location !== undefined) request.location = args.location;
          if (args.notes !== undefined) request.notes = args.notes;
          if (args.url !== undefined) request.url = args.url;
          if (args.availability) request.availability = args.availability;
          const body = await call(request, ctx);
          const fetchedAt = new Date().toISOString();
          const event = stampEvent(body.event, fetchedAt);
          const change = ChangeSchema.parse({
            action: "create",
            deleted: false,
            notFound: false,
            event,
            fetchedAt,
          });
          ctx.logger?.info("Created an event in {calendar}", {
            calendar: event.calendarTitle,
          });
          const eventHandle = await ctx.writeResource(
            "event",
            eventInstanceName(event.id),
            asRecord(event),
          );
          const changeHandle = await ctx.writeResource(
            "change",
            changeInstanceName(event.id),
            asRecord(change),
          );
          return { dataHandles: [eventHandle, changeHandle] };
        },
      },
      update_event: {
        description:
          "Change an existing event. Pass null for location, notes, or url to clear that field. span is this (one occurrence) or future.",
        arguments: UpdateEventArgs,
        outputSpec: [
          {
            name: "event",
            type: "resource",
            description: "The updated event",
          },
          {
            name: "change",
            type: "resource",
            description: "Update result",
          },
        ],
        execute: async (
          input: z.input<typeof UpdateEventArgs>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          const args = UpdateEventArgs.parse(input);
          ctx.logger?.info("Updating an event");
          const zone = zoneFrom(ctx.globalArgs);
          const fields = [
            "title",
            "start",
            "end",
            "allDay",
            "calendar",
            "location",
            "notes",
            "url",
            "availability",
          ] as const;
          if (fields.every((key) => args[key] === undefined)) {
            throw new Error("Nothing to update. Pass at least one field.");
          }
          if (args.url) assertHttpUrl(args.url);
          if (args.start !== undefined && args.end !== undefined) {
            assertSameDateStyle(args.start, args.end);
            assertOrdered(args.start, args.end, zone);
          }
          const request: HelperRequest = {
            command: "update_event",
            id: args.id,
            span: args.span,
            timeZone: zone,
          };
          for (const key of fields) {
            if (args[key] !== undefined) request[key] = args[key];
          }
          const body = await call(request, ctx);
          const fetchedAt = new Date().toISOString();
          const event = stampEvent(body.event, fetchedAt);
          const change = ChangeSchema.parse({
            action: "update",
            deleted: false,
            notFound: false,
            event,
            fetchedAt,
          });
          ctx.logger?.info("Updated an event");
          const eventHandle = await ctx.writeResource(
            "event",
            eventInstanceName(event.id),
            asRecord(event),
          );
          const changeHandle = await ctx.writeResource(
            "change",
            changeInstanceName(event.id),
            asRecord(change),
          );
          return { dataHandles: [eventHandle, changeHandle] };
        },
      },
      delete_event: {
        description:
          "Delete an event. Deleting an id that is already gone succeeds and reports notFound. span is this or future.",
        arguments: DeleteEventArgs,
        outputSpec: [{
          name: "change",
          type: "resource",
          description: "Delete result",
        }],
        execute: async (
          input: z.input<typeof DeleteEventArgs>,
          ctx: ExecContext,
        ): Promise<{ dataHandles: DataHandle[] }> => {
          const args = DeleteEventArgs.parse(input);
          ctx.logger?.info("Deleting an event");
          const body = await call({
            command: "delete_event",
            id: args.id,
            span: args.span,
            timeZone: zoneFrom(ctx.globalArgs),
          }, ctx);
          const fetchedAt = new Date().toISOString();
          const event = body.event === null || body.event === undefined
            ? null
            : stampEvent(body.event, fetchedAt);
          const change = ChangeSchema.parse({
            action: "delete",
            deleted: body.deleted === true,
            notFound: body.notFound === true,
            event,
            fetchedAt,
          });
          const id = event?.id ?? args.id;
          if (change.deleted || change.notFound) {
            await ctx.deleteResource?.(eventInstanceName(id));
          }
          ctx.logger?.info("Delete finished", {
            deleted: change.deleted,
            notFound: change.notFound,
          });
          const handle = await ctx.writeResource(
            "change",
            changeInstanceName(id),
            asRecord(change),
          );
          return { dataHandles: [handle] };
        },
      },
    },
  };
}

const definition = createAppleCalendarBehavior();

/** Apple Calendar model swamp loads from this extension. */
export const model = {
  ...definition,
  type: "@jamesakeech/apple-calendar",
  version: "2026.12.16.1",
};
