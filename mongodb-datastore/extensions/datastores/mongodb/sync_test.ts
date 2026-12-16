import { assertEquals } from "jsr:@std/assert@1";
import { blobInsertErrorIsFatal, ensureUpdatedAtIndex } from "./sync.ts";

Deno.test("duplicate key 11000 is not a fatal blob insert error", () => {
  assertEquals(blobInsertErrorIsFatal(11000), false);
});

Deno.test("document too large 10334 is a fatal blob insert error", () => {
  assertEquals(blobInsertErrorIsFatal(10334), true);
});

Deno.test("any other blob insert error code is fatal", () => {
  assertEquals(blobInsertErrorIsFatal(0), true);
  assertEquals(blobInsertErrorIsFatal(1), true);
  assertEquals(blobInsertErrorIsFatal(50), true);
  assertEquals(blobInsertErrorIsFatal(11001), true);
});

Deno.test("ensureUpdatedAtIndex returns true and does not log on success", async () => {
  const logs: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const result = await ensureUpdatedAtIndex(() => Promise.resolve("ok"));
    assertEquals(result, true);
    assertEquals(logs, []);
  } finally {
    console.error = original;
  }
});

Deno.test("ensureUpdatedAtIndex returns false and logs when create throws", async () => {
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const result = await ensureUpdatedAtIndex(() => {
      throw new Error("index build interrupted");
    });
    assertEquals(result, false);
    assertEquals(logs.length, 1);
    assertEquals(
      logs[0].includes(
        "updatedAt index was not created; watermark pulls will scan _paths until it succeeds",
      ),
      true,
    );
    assertEquals(logs[0].includes("index build interrupted"), true);
  } finally {
    console.error = original;
  }
});
