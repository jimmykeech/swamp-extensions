/**
 * Unit tests for @jamesakeech/apple-reminders.
 *
 * The EventKit helper is stubbed. No Reminders permission is required.
 *
 * @module
 */
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { assertEquals, assertRejects } from "@std/assert";
import { behavior, runBridge } from "./apple_reminders.ts";

// deno-lint-ignore no-explicit-any
const methods = behavior.methods as any;
// deno-lint-ignore no-explicit-any
const checks = behavior.checks as any;

const LIST = {
  id: "70F3C3FF-41DE-45AF-1683-FB4AAF2A5AF5",
  name: "Reminders",
  source: "iCloud",
  writable: true,
};

const REMINDER = {
  id: "67ADC12A-A71E-4363-AD73-23A956B980F9",
  listId: LIST.id,
  listName: LIST.name,
  name: "Milk",
  body: null,
  completed: false,
  completionDate: null,
  dueDate: "2026-12-20",
  allDay: true,
  priority: "none",
  remindAt: null,
  creationDate: "2026-12-16T00:00:00.000Z",
  modificationDate: "2026-12-16T00:00:00.000Z",
  url: null,
};

type Request = { op: string } & Record<string, unknown>;

function bridge(handler: (request: Request) => Record<string, unknown> | Promise<Record<string, unknown>>) {
  const seen: Request[] = [];
  const fn = async (request: Request) => {
    seen.push(request);
    return await handler(request);
  };
  return { seen, fn };
}

Deno.test("macos check passes only on darwin", async () => {
  const result = await checks.macos.execute({});
  assertEquals(result.pass, Deno.build.os === "darwin");
});

Deno.test("lists records one item per list", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, lists: [LIST] }));
  await methods.lists.execute({ _bridge: stub.fn }, context);
  const written = getWrittenResources();
  assertEquals(written.length, 1);
  assertEquals(written[0].specName, "list");
  assertEquals(written[0].name, `list-${LIST.id}`);
  assertEquals(written[0].data.name, "Reminders");
  assertEquals(typeof written[0].data.fetchedAt, "string");
});

Deno.test("reminders reads every list unless one is passed", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: { defaultList: "errands" },
  });
  const stub = bridge(() => ({ ok: true, reminders: [REMINDER] }));
  await methods.reminders.execute({ _bridge: stub.fn }, context);
  assertEquals(stub.seen[0], { op: "reminders", includeCompleted: false });
  assertEquals(getWrittenResources()[0].name, `reminder-${REMINDER.id}`);
});

Deno.test("create uses defaultList when list is omitted", async () => {
  const { context } = createModelTestContext({
    globalArgs: { defaultList: "errands" },
  });
  const stub = bridge(() => ({ ok: true, reminder: REMINDER }));
  await methods.create.execute({ _bridge: stub.fn, name: "Milk" }, context);
  assertEquals(stub.seen[0].list, "errands");
});

Deno.test("reminders uppercases a list id and can include completed", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, reminders: [] }));
  await methods.reminders.execute({
    _bridge: stub.fn,
    list: "70f3c3ff-41de-45af-1683-fb4aaf2a5af5",
    includeCompleted: true,
  }, context);
  assertEquals(stub.seen[0].list, LIST.id);
  assertEquals(stub.seen[0].includeCompleted, true);
});

Deno.test("sync records lists and reminders", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, lists: [LIST], reminders: [REMINDER] }));
  await methods.sync.execute({ _bridge: stub.fn, includeCompleted: false }, context);
  const written = getWrittenResources();
  assertEquals(written.map((item: { specName: string }) => item.specName), ["list", "reminder"]);
});

Deno.test("get accepts an AppleScript reminder id", async () => {
  const { context, getWrittenResources } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, reminder: REMINDER }));
  await methods.get.execute({
    _bridge: stub.fn,
    id: `x-apple-reminder://${REMINDER.id.toLowerCase()}`,
  }, context);
  assertEquals(stub.seen[0].id, REMINDER.id);
  assertEquals(getWrittenResources()[0].name, `reminder-${REMINDER.id}`);
});

Deno.test("create sends an all-day due date and priority", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, reminder: REMINDER }));
  await methods.create.execute({
    _bridge: stub.fn,
    name: "Milk",
    dueDate: "2026-12-20",
    priority: "high",
    body: "2%",
  }, context);
  assertEquals(stub.seen[0].name, "Milk");
  assertEquals(stub.seen[0].priority, "high");
  assertEquals(stub.seen[0].body, "2%");
  assertEquals(stub.seen[0].due, { allDay: true, year: 2026, month: 12, day: 20 });
});

Deno.test("create sends a timed due date as an instant", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, reminder: REMINDER }));
  await methods.create.execute({
    _bridge: stub.fn,
    name: "Call",
    dueDate: "2026-12-20T15:30:00Z",
    remindAt: "2026-12-20T15:00:00Z",
  }, context);
  assertEquals(stub.seen[0].due, { allDay: false, iso: "2026-12-20T15:30:00.000Z" });
  assertEquals(stub.seen[0].remindAt, "2026-12-20T15:00:00.000Z");
  assertEquals(stub.seen[0].priority, "none");
});

Deno.test("create rejects an impossible due date before calling Reminders", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  let called = false;
  await assertRejects(
    () =>
      methods.create.execute({
        _bridge: () => {
          called = true;
          return { ok: true, reminder: REMINDER };
        },
        name: "Milk",
        dueDate: "2026-02-31",
      }, context),
    Error,
    "dueDate",
  );
  assertEquals(called, false);
});

Deno.test("update clears a due date with an empty string", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  const stub = bridge(() => ({ ok: true, reminder: { ...REMINDER, dueDate: null, allDay: false } }));
  await methods.update.execute({
    _bridge: stub.fn,
    id: REMINDER.id,
    dueDate: "",
    body: "",
  }, context);
  assertEquals(stub.seen[0].due, null);
  assertEquals(stub.seen[0].body, "");
});

Deno.test("update refuses an empty change", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  await assertRejects(
    () => methods.update.execute({ _bridge: () => ({ ok: true }), id: REMINDER.id }, context),
    Error,
    "update needs",
  );
});

function recordingContext(stored: Array<{ name: string; attributes: Record<string, unknown> }> = []) {
  const written: Array<{ specName: string; name: string }> = [];
  const deleted: string[] = [];
  const context = {
    globalArgs: {},
    definition: { name: "apple-reminders" },
    writeResource: (specName: string, name: string) => {
      written.push({ specName, name });
      return Promise.resolve({ name });
    },
    deleteResource: (name: string) => {
      deleted.push(name);
      return Promise.resolve();
    },
    readModelData: (_name: string, spec?: string) =>
      Promise.resolve(spec === "reminder" ? stored : []),
  };
  return { context, written, deleted };
}

Deno.test("complete defaults to completed and delete removes the record", async () => {
  const { context, deleted } = recordingContext();
  const stub = bridge((request) => {
    if (request.op === "complete") return { ok: true, reminder: { ...REMINDER, completed: true } };
    return { ok: true, id: REMINDER.id };
  });
  await methods.complete.execute({ _bridge: stub.fn, id: REMINDER.id }, context);
  assertEquals(stub.seen[0].completed, true);
  await methods.delete.execute({ _bridge: stub.fn, id: REMINDER.id }, context);
  assertEquals(deleted, [`reminder-${REMINDER.id}`]);
});

Deno.test("delete removes the stored record when the reminder is already gone", async () => {
  const { context, deleted } = recordingContext();
  await methods.delete.execute({
    _bridge: () => Promise.resolve({ ok: true, id: REMINDER.id, notFound: true }),
    id: REMINDER.id,
  }, context);
  assertEquals(deleted, [`reminder-${REMINDER.id}`]);
});

Deno.test("a helper failure writes nothing", async () => {
  const { context, written, deleted } = recordingContext();
  await assertRejects(
    () =>
      methods.reminders.execute({
        _bridge: () => Promise.reject(new Error("No Reminders list matches \"Nope\".")),
      }, context),
    Error,
    "Nope",
  );
  assertEquals(written, []);
  assertEquals(deleted, []);
});

Deno.test("reminders drops stored reminders in the same list that were not returned", async () => {
  const gone = "22222222-2222-2222-2222-222222222222";
  const other = "33333333-3333-3333-3333-333333333333";
  const { context, deleted } = recordingContext([
    { name: `reminder-${gone}`, attributes: { listId: LIST.id, listName: LIST.name } },
    { name: `reminder-${other}`, attributes: { listId: "OTHER", listName: "Work" } },
  ]);
  await methods.reminders.execute({
    _bridge: () => Promise.resolve({ ok: true, reminders: [REMINDER] }),
    list: LIST.name,
  }, context);
  assertEquals(deleted, [`reminder-${gone}`]);
});

Deno.test("rejects a reminder id that is not an identifier", async () => {
  const { context } = createModelTestContext({ globalArgs: {} });
  await assertRejects(
    () => methods.get.execute({ _bridge: () => ({ ok: true }), id: "../secret" }, context),
    Error,
    "reminder id",
  );
});

Deno.test("runBridge returns helper JSON and reports denial", async () => {
  let payload = "";
  const result = await runBridge("/tmp/reminders.js", { op: "lists" }, {
    exec: (body) => {
      payload = body;
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ ok: true, lists: [] }),
        stderr: "",
      });
    },
  });
  assertEquals(JSON.parse(payload), { op: "lists" });
  assertEquals(result.lists, []);

  await assertRejects(
    () =>
      runBridge("/tmp/reminders.js", { op: "lists" }, {
        exec: () =>
          Promise.resolve({
            code: 1,
            stdout: "",
            stderr: "Not authorized to send Apple events to Reminders. (-1743)",
          }),
      }),
    Error,
    "Privacy & Security",
  );

  await assertRejects(
    () =>
      runBridge("/tmp/reminders.js", { op: "get" }, {
        exec: () =>
          Promise.resolve({
            code: 0,
            stdout: JSON.stringify({ ok: false, error: "No reminder with id ABC" }),
            stderr: "",
          }),
      }),
    Error,
    "No reminder with id ABC",
  );
});

Deno.test("runBridge stops when the run is already cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  await assertRejects(
    () =>
      runBridge("/tmp/reminders.js", { op: "lists" }, {
        signal: controller.signal,
        exec: () => Promise.reject(new Error("osascript should not run")),
      }),
    Error,
    "cancelled",
  );
});

Deno.test("runBridge surfaces a non-json helper failure", async () => {
  await assertRejects(
    () =>
      runBridge("/tmp/reminders.js", { op: "lists" }, {
        exec: () => Promise.resolve({ code: 1, stdout: "", stderr: "osascript: syntax error" }),
      }),
    Error,
    "syntax error",
  );
});
