import { assertEquals, assertMatch } from "jsr:@std/assert@1.0.19";
import { INSTRUMENTATION_VERSION, redactSecret } from "./tracing.ts";

Deno.test("INSTRUMENTATION_VERSION matches manifest.yaml version", async () => {
  const manifest = await Deno.readTextFile(
    new URL("../../../manifest.yaml", import.meta.url),
  );
  const match = manifest.match(/^version:\s*"([^"]+)"\s*$/m);
  assertMatch(manifest, /^version:/m);
  assertEquals(INSTRUMENTATION_VERSION, match?.[1]);
});

Deno.test("redactSecret replaces an exact echo", () => {
  assertEquals(
    redactSecret("rejected value: SECRET-ECHOED-BY-SERVER-7c4d", [
      "SECRET-ECHOED-BY-SERVER-7c4d",
    ]),
    "rejected value: [redacted]",
  );
});

Deno.test("redactSecret replaces the JSON-escaped form of a quoted secret", () => {
  const secret = 'say "hi"';
  const escaped = JSON.stringify(secret).slice(1, -1);
  const out = redactSecret(`rejected value: ${escaped}`, [secret]);
  assertEquals(out.includes(secret), false);
  assertEquals(out.includes(escaped), false);
  assertEquals(out.includes("[redacted]"), true);
});

Deno.test("redactSecret skips strings shorter than 4 characters", () => {
  assertEquals(redactSecret("value: abc", ["abc"]), "value: abc");
  assertEquals(redactSecret("value: abcd", ["abcd"]), "value: [redacted]");
});
