import { assertEquals } from "jsr:@std/assert@1";
import {
  isUnknownHelloCommand,
  type HelloCommandDocument,
  normalizeHelloReply,
  sanitizeUri,
} from "./verifier.ts";

Deno.test("sanitizeUri redacts userinfo at the last @ in the authority", () => {
  assertEquals(
    sanitizeUri("mongodb://user:p@ssword@host:27017/db"),
    "mongodb://***@host:27017/db",
  );
  assertEquals(sanitizeUri("mongodb://user@host"), "mongodb://***@host");
  assertEquals(sanitizeUri("mongodb://host:27017"), "mongodb://host:27017");
});

Deno.test("hello-shaped reply is a writable primary", () => {
  const status = normalizeHelloReply({
    setName: "rs0",
    isWritablePrimary: true,
    primary: "a:27017",
  });
  assertEquals(status.setName, "rs0");
  assertEquals(status.isWritablePrimary, true);
  assertEquals(status.primary, "a:27017");
});

Deno.test("isMaster-shaped reply is a writable primary", () => {
  const status = normalizeHelloReply({
    setName: "rs0",
    ismaster: true,
    primary: "a:27017",
  });
  assertEquals(status.setName, "rs0");
  assertEquals(status.isWritablePrimary, true);
  assertEquals(status.primary, "a:27017");
});

Deno.test("isMaster secondary is not a writable primary", () => {
  const status = normalizeHelloReply({
    setName: "rs0",
    ismaster: false,
  });
  assertEquals(status.setName, "rs0");
  assertEquals(status.isWritablePrimary, false);
});

Deno.test("ok-only reply has no set name", () => {
  const status = normalizeHelloReply({ ok: 1 } as HelloCommandDocument);
  assertEquals(status.setName, undefined);
  assertEquals(status.isWritablePrimary, false);
});

Deno.test("Mongo error code 59 is an unknown hello command", () => {
  assertEquals(isUnknownHelloCommand({ code: 59 }), true);
});

Deno.test("no such command: hello is an unknown hello command", () => {
  assertEquals(
    isUnknownHelloCommand(new Error("no such command: hello")),
    true,
  );
});

Deno.test("a network error is not an unknown hello command", () => {
  assertEquals(
    isUnknownHelloCommand(new Error("connect ECONNREFUSED")),
    false,
  );
});
