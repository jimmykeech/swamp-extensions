import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { ConfigSchema } from "./config.ts";
import { datastore } from "./mod.ts";

function createProvider() {
  return datastore.createProvider(ConfigSchema.parse({
    uri: "mongodb://mongo.example.com:27017/?replicaSet=rs0",
    username: "svc-swamp",
    namespace: "example",
  }));
}

Deno.test("resolveDatastorePath creates <repo>/.swamp/datastore", async () => {
  const repo = await Deno.makeTempDir({ prefix: "mongodb-datastore-mod-" });
  try {
    const path = createProvider().resolveDatastorePath(repo);
    assertEquals(path, `${repo}/.swamp/datastore`);
    assertEquals((await Deno.stat(path)).isDirectory, true);
  } finally {
    await Deno.remove(repo, { recursive: true });
  }
});

Deno.test("resolveDatastorePath throws when mkdir cannot create the path", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "mongodb-datastore-mod-" });
  try {
    const repo = `${tmp}/repo`;
    await Deno.mkdir(repo);
    await Deno.writeTextFile(`${repo}/.swamp`, "not a directory");
    assertThrows(() => createProvider().resolveDatastorePath(repo));
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
