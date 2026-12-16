import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { collectionPrefix, ConfigSchema, loadDotEnv } from "./config.ts";

const TEST_KEY = "MONGO_PASSWORD_TEST";

async function withSavedEnv(fn: () => Promise<void>): Promise<void> {
  const previous = Deno.env.get(TEST_KEY);
  const previousExport = Deno.env.get("export");
  try {
    Deno.env.delete(TEST_KEY);
    Deno.env.delete("export");
    await fn();
  } finally {
    if (previous === undefined) Deno.env.delete(TEST_KEY);
    else Deno.env.set(TEST_KEY, previous);
    if (previousExport === undefined) Deno.env.delete("export");
    else Deno.env.set("export", previousExport);
  }
}

async function withTempRepo(
  envContents: string | null,
  fn: (repoDir: string) => Promise<void>,
): Promise<void> {
  const repoDir = await Deno.makeTempDir({
    prefix: "mongodb-datastore-config-",
  });
  try {
    if (envContents !== null) {
      await Deno.writeTextFile(`${repoDir}/.env`, envContents);
    }
    await fn(repoDir);
  } finally {
    await Deno.remove(repoDir, { recursive: true });
  }
}

Deno.test("tenant IDs cannot alias another repository collection prefix", () => {
  const base = { uri: "mongodb://unused", username: "unused" };
  const valid = ConfigSchema.parse({ ...base, tenantId: "a", namespace: "b_r_c" });
  assertEquals(collectionPrefix(valid), "t_a_r_b_r_c");
  assertThrows(
    () => ConfigSchema.parse({ ...base, tenantId: "a_r_b", namespace: "c" }),
    Error,
    "reserved collection separator",
  );
});

Deno.test("loadDotEnv loads export KEY=value without treating export as a key", async () => {
  await withSavedEnv(async () => {
    await withTempRepo(`export ${TEST_KEY}=s3cret\n`, async (repoDir) => {
      await loadDotEnv(repoDir);
      assertEquals(Deno.env.get(TEST_KEY), "s3cret");
      assertEquals(Deno.env.get("export"), undefined);
    });
  });
});

Deno.test("loadDotEnv loads export with extra whitespace and double-quoted values", async () => {
  await withSavedEnv(async () => {
    await withTempRepo(`export  ${TEST_KEY}="s3cret"\n`, async (repoDir) => {
      await loadDotEnv(repoDir);
      assertEquals(Deno.env.get(TEST_KEY), "s3cret");
    });
  });
});

Deno.test("loadDotEnv still loads KEY=value lines with no export prefix", async () => {
  await withSavedEnv(async () => {
    await withTempRepo(`${TEST_KEY}=s3cret\n`, async (repoDir) => {
      await loadDotEnv(repoDir);
      assertEquals(Deno.env.get(TEST_KEY), "s3cret");
    });
  });
});

Deno.test("loadDotEnv unwraps single-quoted values and skips blanks and comments", async () => {
  await withSavedEnv(async () => {
    await withTempRepo(
      `\n# ignore me\n${TEST_KEY}='s3cret'\n`,
      async (repoDir) => {
        await loadDotEnv(repoDir);
        assertEquals(Deno.env.get(TEST_KEY), "s3cret");
      },
    );
  });
});

Deno.test("loadDotEnv does not overwrite a variable already set in the process", async () => {
  await withSavedEnv(async () => {
    Deno.env.set(TEST_KEY, "already-set");
    await withTempRepo(`export ${TEST_KEY}=s3cret\n`, async (repoDir) => {
      await loadDotEnv(repoDir);
      assertEquals(Deno.env.get(TEST_KEY), "already-set");
    });
  });
});

Deno.test("loadDotEnv returns without throwing when .env is missing", async () => {
  await withSavedEnv(async () => {
    await withTempRepo(null, async (repoDir) => {
      await loadDotEnv(repoDir);
      assertEquals(Deno.env.get(TEST_KEY), undefined);
    });
  });
});
