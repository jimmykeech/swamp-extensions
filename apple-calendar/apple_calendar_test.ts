/**
 * Unit tests for @jamesakeech/apple-calendar.
 *
 * The EventKit helper is replaced with a stub, so these tests do not compile
 * Swift or read Calendar.
 *
 * @module
 */
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { createAppleCalendarBehavior } from "./apple_calendar.ts";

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
  assertStringIncludes(error.message, "Privacy & Security");
});

Deno.test("the behavior type is the apple calendar extension", () => {
  const behavior = createAppleCalendarBehavior();
  assertEquals(behavior.type, "@jamesakeech/apple-calendar");
  assertEquals(behavior.version, "2026.12.16.1");
});
