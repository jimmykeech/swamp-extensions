import { assertEquals } from "jsr:@std/assert@1";
import { heartbeatOutcome } from "./lock.ts";

Deno.test("a thrown heartbeat error is retry", () => {
  assertEquals(heartbeatOutcome({ error: new Error("network") }), "retry");
});

Deno.test("matchedCount 0 is lost", () => {
  assertEquals(heartbeatOutcome({ matchedCount: 0 }), "lost");
});

Deno.test("matchedCount greater than 0 is renewed", () => {
  assertEquals(heartbeatOutcome({ matchedCount: 1 }), "renewed");
});
