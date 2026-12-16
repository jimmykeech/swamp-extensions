/**
 * Unit tests for @jamesakeech/apple-calendar.
 *
 * The EventKit helper is replaced with a stub, so these tests do not read
 * Calendar. The helper self-test compiles Swift when the process may write
 * and run programs.
 *
 * @module
 */
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { createAppleCalendarBehavior, model } from "./apple_calendar.ts";

const GLOBAL = {
  timeZone: "Australia/Sydney",
  swiftc: "/usr/bin/swiftc",
};

type Write = { spec: string; name: string; data: Record<string, unknown> };

function harness(
  run: (request: Record<string, unknown>) => Promise<unknown> | unknown,
  now?: Date,
) {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Write[] = [];
  const removed: string[] = [];
  const behavior = createAppleCalendarBehavior({
    now: () => now ?? new Date("2026-12-15T14:00:00.000Z"),
    run: (request) => {
      requests.push(request);
      return run(request);
    },
  });
  const ctx = {
    globalArgs: GLOBAL,
    definition: { name: "apple-calendar" },
    readModelData: () => Promise.resolve([] as Array<{
      name: string;
      attributes?: Record<string, unknown>;
    }>),
    writeResource: (
      spec: string,
      name: string,
      data: Record<string, unknown>,
    ) => {
      writes.push({ spec, name, data });
      return Promise.resolve({ name });
    },
    deleteResource: (name: string) => {
      removed.push(name);
      return Promise.resolve();
    },
  };
  return { behavior, requests, writes, removed, ctx };
}

const EVENT = {
  id: "item/abc",
  eventId: "evt-1",
  calendarId: "cal-1",
  calendarTitle: "Home",
  title: "Standup",
  start: "2026-12-16T09:00:00.000+11:00",
  end: "2026-12-16T09:30:00.000+11:00",
  startDate: null,
  endDate: null,
  allDay: false,
  timeZone: "Australia/Sydney",
  location: "Kitchen",
  notes: null,
  notesTruncated: false,
  url: null,
  availability: "busy",
  status: "confirmed",
  recurring: false,
  recurrence: null,
  occurrenceStart: null,
  detached: false,
  writable: true,
  attendeesTruncated: false,
  attendees: [],
};

Deno.test("list_events defaults to the next 7 local days", async () => {
  const { behavior, requests, writes, ctx } = harness(() => ({
    ok: true,
    truncated: false,
    events: [],
  }));
  const result = await behavior.methods.list_events.execute({}, ctx);
  assertEquals(requests[0].command, "list_events");
  assertEquals(requests[0].timeZone, "Australia/Sydney");
  assertEquals(requests[0].includeCanceled, false);
  assertEquals(requests[0].limit, 200);
  assertEquals(requests[0].start, "2026-12-15T13:00:00.000Z");
  assertEquals(requests[0].end, "2026-12-22T13:00:00.000Z");
  assertEquals(writes[0].spec, "events");
  assertEquals(writes[0].name, "events");
  assertEquals(writes[0].data.count, 0);
  assertEquals(result.dataHandles, [{ name: "events" }]);
});

Deno.test("list_events keeps local midnights across the Sydney DST change", async () => {
  const { behavior, requests, ctx } = harness(
    () => ({ ok: true, truncated: false, events: [] }),
    new Date("2026-04-04T14:00:00.000Z"),
  );
  await behavior.methods.list_events.execute({}, ctx);
  assertEquals(requests[0].start, "2026-04-04T13:00:00.000Z");
  assertEquals(requests[0].end, "2026-04-11T14:00:00.000Z");
});

Deno.test("list_events stores each event and drops one that left the window", async () => {
  const { behavior, writes, removed, ctx } = harness(() => ({
    ok: true,
    truncated: false,
    events: [EVENT],
  }));
  ctx.readModelData = () =>
    Promise.resolve([
      {
        name: "event-item_abc",
        attributes: { start: EVENT.start, end: EVENT.end },
      },
      {
        name: "event-gone",
        attributes: { start: EVENT.start, end: EVENT.end },
      },
      {
        name: "event-outside",
        attributes: {
          start: "2020-01-01T00:00:00.000Z",
          end: "2020-01-01T01:00:00.000Z",
        },
      },
    ]);
  const result = await behavior.methods.list_events.execute({}, ctx);
  assertEquals(writes.map((write) => write.name), ["event-item_abc", "events"]);
  assertEquals(removed, ["event-gone"]);
  assertEquals(result.dataHandles.map((handle) => handle.name), [
    "event-item_abc",
    "events",
  ]);
});

Deno.test("list_events records the full total and the next start", async () => {
  const { behavior, writes, ctx } = harness(() => ({
    ok: true,
    truncated: true,
    total: 5,
    nextStart: "2026-12-18T00:00:00.000Z",
    events: [EVENT],
  }));
  await behavior.methods.list_events.execute({}, ctx);
  const summary = writes.find((write) => write.name === "events");
  assertEquals(summary?.data.total, 5);
  assertEquals(summary?.data.truncated, true);
  assertEquals(summary?.data.nextStart, "2026-12-18T00:00:00.000Z");
  assertEquals(summary?.data.count, 1);
});

Deno.test("list_events can leave notes and attendees out of the request", async () => {
  const { behavior, requests, ctx } = harness(() => ({
    ok: true,
    truncated: false,
    total: 0,
    events: [],
  }));
  await behavior.methods.list_events.execute({
    includeNotes: false,
    includeAttendees: false,
  }, ctx);
  assertEquals(requests[0].includeNotes, false);
  assertEquals(requests[0].includeAttendees, false);
});

Deno.test("freebusy stores intervals and asks to skip canceled events", async () => {
  const { behavior, requests, writes, ctx } = harness(() => ({
    ok: true,
    truncated: false,
    total: 1,
    nextStart: null,
    intervals: [{
      start: "2026-12-16T09:00:00.000Z",
      end: "2026-12-16T09:30:00.000Z",
      availability: "busy",
      calendarId: "cal-1",
      calendarTitle: "Home",
      allDay: false,
    }],
  }));
  await behavior.methods.freebusy.execute({}, ctx);
  assertEquals(requests[0].command, "freebusy");
  assertEquals(requests[0].includeCanceled, false);
  assertEquals(writes[0].spec, "freebusy");
  assertEquals(writes[0].data.count, 1);
  assertEquals("title" in (writes[0].data.intervals as Array<Record<string, unknown>>)[0], false);
});

Deno.test("sync stores calendars and events and drops one that left the window", async () => {
  const { behavior, requests, writes, removed, ctx } = harness(() => ({
    ok: true,
    truncated: false,
    total: 1,
    nextStart: null,
    calendars: [{
      id: "cal-1",
      title: "Home",
      source: "iCloud",
      sourceType: "caldav",
      type: "caldav",
      writable: true,
      subscribed: false,
      immutable: false,
      isDefault: true,
      color: "#FF0000",
    }],
    events: [EVENT],
  }));
  ctx.readModelData = () =>
    Promise.resolve([
      {
        name: "event-item_abc",
        attributes: { start: EVENT.start, end: EVENT.end, calendarTitle: "Home" },
      },
      {
        name: "event-gone",
        attributes: { start: EVENT.start, end: EVENT.end, calendarTitle: "Home" },
      },
      {
        name: "event-other",
        attributes: {
          start: EVENT.start,
          end: EVENT.end,
          calendarTitle: "Work",
        },
      },
    ]);
  await behavior.methods.sync.execute({ calendar: "Home" }, ctx);
  assertEquals(requests[0].command, "sync");
  assertEquals(requests[0].calendar, "Home");
  assertEquals("query" in requests[0], false);
  assertEquals(writes.map((write) => write.name), [
    "calendars",
    "event-item_abc",
    "events",
  ]);
  assertEquals(removed, ["event-gone"]);
});

Deno.test("sync keeps stored events when the window is truncated", async () => {
  const { behavior, removed, ctx } = harness(() => ({
    ok: true,
    truncated: true,
    total: 400,
    nextStart: "2026-12-18T00:00:00.000Z",
    calendars: [],
    events: [],
  }));
  ctx.readModelData = () =>
    Promise.resolve([{
      name: "event-gone",
      attributes: { start: EVENT.start, end: EVENT.end },
    }]);
  await behavior.methods.sync.execute({}, ctx);
  assertEquals(removed, []);
});

Deno.test("list_events rejects a start without an end", async () => {
  const { behavior, requests, ctx } = harness(() => ({ ok: true }));
  await assertRejects(
    () => behavior.methods.list_events.execute({ start: "2026-12-16" }, ctx),
    Error,
    "both start and end",
  );
  assertEquals(requests.length, 0);
});

Deno.test("list_calendars records the helper calendars", async () => {
  const { behavior, writes, ctx } = harness(() => ({
    ok: true,
    calendars: [{
      id: "cal-1",
      title: "Home",
      source: "iCloud",
      sourceType: "caldav",
      type: "caldav",
      writable: true,
      subscribed: false,
      immutable: false,
      isDefault: true,
      color: "#FF0000",
    }],
  }));
  await behavior.methods.list_calendars.execute({}, ctx);
  assertEquals(writes[0].name, "calendars");
  assertEquals(writes[0].data.count, 1);
});

Deno.test("create_event sends an all-day date pair and stores the new id", async () => {
  const { behavior, requests, writes, ctx } = harness(() => ({
    ok: true,
    event: { ...EVENT, id: "item/abc", allDay: true },
  }));
  await behavior.methods.create_event.execute({
    title: "Leave",
    start: "2026-12-20",
    end: "2026-12-21",
    location: "Away",
  }, ctx);
  assertEquals(requests[0].allDay, true);
  assertEquals(requests[0].start, "2026-12-20");
  assertEquals(requests[0].end, "2026-12-21");
  assertEquals(requests[0].location, "Away");
  assertEquals(writes.map((write) => write.name), [
    "event-item_abc",
    "change-item_abc",
  ]);
});

Deno.test("create_event sends a weekly repeat and an alarm", async () => {
  const { behavior, requests, ctx } = harness(() => ({
    ok: true,
    event: EVENT,
  }));
  await behavior.methods.create_event.execute({
    title: "Standup",
    start: "2026-12-16T09:00:00Z",
    end: "2026-12-16T09:30:00Z",
    repeat: "weekly",
    repeatInterval: 2,
    alarmMinutes: 15,
  }, ctx);
  assertEquals(requests[0].repeat, "weekly");
  assertEquals(requests[0].repeatInterval, 2);
  assertEquals(requests[0].alarmMinutes, 15);
});

Deno.test("update_event can clear an alarm", async () => {
  const { behavior, requests, ctx } = harness(() => ({
    ok: true,
    event: EVENT,
  }));
  await behavior.methods.update_event.execute({
    id: "item/abc",
    alarmMinutes: null,
  }, ctx);
  assertEquals(requests[0].alarmMinutes, null);
});

Deno.test("create_event can set the event time zone", async () => {
  const { behavior, requests, ctx } = harness(() => ({
    ok: true,
    event: EVENT,
  }));
  await behavior.methods.create_event.execute({
    title: "Call",
    start: "2026-12-16T09:00:00-05:00",
    end: "2026-12-16T09:30:00-05:00",
    timeZone: "America/New_York",
  }, ctx);
  assertEquals(requests[0].timeZone, "America/New_York");
  assertEquals(requests[0].setTimeZone, true);
});

Deno.test("create_event rejects an unknown time zone", async () => {
  const { behavior, requests, ctx } = harness(() => ({ ok: true }));
  await assertRejects(
    () =>
      behavior.methods.create_event.execute({
        title: "Call",
        start: "2026-12-16T09:00:00Z",
        end: "2026-12-16T09:30:00Z",
        timeZone: "Not/AZone",
      }, ctx),
    Error,
    "Unknown time zone",
  );
  assertEquals(requests.length, 0);
});

Deno.test("create_event rejects an end that is not after the start", async () => {
  const { behavior, requests, ctx } = harness(() => ({ ok: true }));
  await assertRejects(
    () =>
      behavior.methods.create_event.execute({
        title: "Backwards",
        start: "2026-12-16T10:00:00Z",
        end: "2026-12-16T09:00:00Z",
      }, ctx),
    Error,
    "end must be after start",
  );
  assertEquals(requests.length, 0);
});

Deno.test("create_event rejects a non-http url", async () => {
  const { behavior, ctx } = harness(() => ({ ok: true }));
  await assertRejects(
    () =>
      behavior.methods.create_event.execute({
        title: "Link",
        start: "2026-12-16T10:00:00Z",
        end: "2026-12-16T11:00:00Z",
        url: "javascript:alert(1)",
      }, ctx),
    Error,
    "http or https",
  );
});

Deno.test("update_event sends null to clear a location and keeps other fields off the request", async () => {
  const { behavior, requests, ctx } = harness(() => ({
    ok: true,
    event: { ...EVENT, location: null },
  }));
  await behavior.methods.update_event.execute({
    id: "item/abc",
    location: null,
  }, ctx);
  assertEquals(requests[0].location, null);
  assertEquals(requests[0].span, "this");
  assertEquals("title" in requests[0], false);
  assertEquals("notes" in requests[0], false);
});

Deno.test("update_event requires start and end when allDay changes", async () => {
  const { behavior, requests, ctx } = harness(() => ({ ok: true }));
  await assertRejects(
    () =>
      behavior.methods.update_event.execute({
        id: "item/abc",
        allDay: true,
      }, ctx),
    Error,
    "both start and end",
  );
  assertEquals(requests.length, 0);
});

Deno.test("update_event refuses an empty patch", async () => {
  const { behavior, requests, ctx } = harness(() => ({ ok: true }));
  await assertRejects(
    () => behavior.methods.update_event.execute({ id: "item/abc" }, ctx),
    Error,
    "Nothing to update",
  );
  assertEquals(requests.length, 0);
});

Deno.test("delete_event is idempotent when the event is already gone", async () => {
  const { behavior, writes, removed, ctx } = harness(() => ({
    ok: true,
    deleted: false,
    notFound: true,
    event: null,
  }));
  await behavior.methods.delete_event.execute({ id: "missing/id" }, ctx);
  assertEquals(writes[0].spec, "change");
  assertEquals(writes[0].data.notFound, true);
  assertEquals(writes[0].data.deleted, false);
  assertEquals(removed, ["event-missing_id"]);
});

Deno.test("a denied helper response is the method error", async () => {
  const { behavior, ctx } = harness(() => ({
    ok: false,
    code: "access_denied",
    message:
      "Calendar access was not granted. System Settings → Privacy & Security → Calendars",
  }));
  const error = await assertRejects(
    () => behavior.methods.list_calendars.execute({}, ctx),
    Error,
  );
  assertStringIncludes(error.message, "access_denied");
  assertStringIncludes(error.message, "Privacy & Security");
});

Deno.test("update_event addresses one occurrence and stores it under that start", async () => {
  const occurrenceStart = "2026-12-16T09:00:00.000+11:00";
  const { behavior, requests, writes, ctx } = harness(() => ({
    ok: true,
    event: { ...EVENT, recurring: true, occurrenceStart },
  }));
  await behavior.methods.update_event.execute({
    id: "item/abc",
    occurrenceStart,
    title: "Standup",
  }, ctx);
  assertEquals(requests[0].occurrenceStart, occurrenceStart);
  assertEquals(writes[0].name, "event-item_abc-2026-12-16T09_00_00.000_11_00");
  assertEquals(writes[1].name, "change-item_abc-2026-12-16T09_00_00.000_11_00");
});

Deno.test("delete_event removes the occurrence record and the legacy series record", async () => {
  const occurrenceStart = "2026-12-16T09:00:00.000+11:00";
  const { behavior, requests, removed, ctx } = harness(() => ({
    ok: true,
    deleted: true,
    notFound: false,
    event: { ...EVENT, recurring: true, occurrenceStart },
  }));
  await behavior.methods.delete_event.execute({
    id: "item/abc",
    occurrenceStart,
  }, ctx);
  assertEquals(requests[0].occurrenceStart, occurrenceStart);
  assertEquals(removed, [
    "event-item_abc-2026-12-16T09_00_00.000_11_00",
    "event-item_abc",
  ]);
});

const helperSelfTestAllowed = await Promise.all([
  Deno.permissions.query({ name: "read" }),
  Deno.permissions.query({ name: "write" }),
  Deno.permissions.query({ name: "run" }),
]).then((results) => results.every((result) => result.state === "granted"));

Deno.test({
  name: "helper self_test locks GMT all-day dates and the second occurrence",
  ignore: !helperSelfTestAllowed,
  fn: async () => {
  const dir = await Deno.makeTempDir({ prefix: "apple-cal-self-" });
  const source = await Deno.readTextFile(
    new URL("./helper/main.swift.txt", import.meta.url),
  );
  const src = `${dir}/main.swift`;
  const bin = `${dir}/helper`;
  await Deno.writeTextFile(src, source);
  const arch = Deno.build.arch === "aarch64" ? "arm64" : "x86_64";
  const compiled = await new Deno.Command("swiftc", {
    args: [
      "-swift-version",
      "5",
      "-target",
      `${arch}-apple-macosx14.0`,
      "-framework",
      "EventKit",
      "-framework",
      "Foundation",
      "-framework",
      "AppKit",
      "-o",
      bin,
      src,
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (compiled.code !== 0) {
    throw new Error(new TextDecoder().decode(compiled.stderr).slice(0, 1500));
  }
  const proc = new Deno.Command(bin, {
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const writer = proc.stdin.getWriter();
  await writer.write(
    new TextEncoder().encode(JSON.stringify({ command: "self_test" })),
  );
  await writer.close();
  const result = await proc.output();
  const body = JSON.parse(new TextDecoder().decode(result.stdout));
  assertEquals(body.ok, true);
  assertEquals(body.day, "2026-12-20");
  assertEquals(body.secondOccurrence, 1);
  assertEquals(body.nearMiss, -1);
  await Deno.remove(dir, { recursive: true });
  },
});

Deno.test("the behavior type is the apple calendar extension", () => {
  const behavior = createAppleCalendarBehavior();
  assertEquals(behavior.type, "@jamesakeech/apple-calendar");
  assertEquals(behavior.version, "2026.12.16.18");
  assertEquals(model.version, behavior.version);
  assertEquals(model.type, behavior.type);
  assertEquals(model.upgrades.at(-1)?.toVersion, model.version);
});
