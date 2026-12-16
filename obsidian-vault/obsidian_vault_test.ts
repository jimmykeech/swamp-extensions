/**
 * Unit tests for @jamesakeech/obsidian-vault.
 *
 * Notes are written in a temporary directory. Obsidian's registry is not read.
 *
 * @module
 */
import path from "node:path";
import { createModelTestContext } from "@swamp-club/swamp-testing";
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { behavior, vaultFiles } from "./obsidian_vault.ts";

// deno-lint-ignore no-explicit-any
const methods = behavior.methods as any;
// deno-lint-ignore no-explicit-any
const checks = behavior.checks as any;

async function withVault(
  files: Record<string, string>,
  fn: (root: string) => Promise<void>,
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "obsidian-vault-" });
  try {
    for (const [relative, content] of Object.entries(files)) {
      const abs = path.join(root, ...relative.split("/"));
      await Deno.mkdir(path.dirname(abs), { recursive: true });
      await Deno.writeTextFile(abs, content);
    }
    await fn(root);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

Deno.test("registry path follows the host layout", () => {
  assertEquals(
    vaultFiles.registryPath("darwin", "/Users/me", {}),
    "/Users/me/Library/Application Support/obsidian/obsidian.json",
  );
  assertEquals(
    vaultFiles.registryPath("linux", "/home/me", {}),
    "/home/me/.config/obsidian/obsidian.json",
  );
  assertEquals(
    vaultFiles.registryPath("linux", "/home/me", { XDG_CONFIG_HOME: "/cfg" }),
    "/cfg/obsidian/obsidian.json",
  );
  assertEquals(
    vaultFiles.registryPath("windows", "C:\\Users\\me", {
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
    }),
    "C:\\Users\\me\\AppData\\Roaming\\obsidian\\obsidian.json",
  );
});

Deno.test("registry accepts path fields and path keys", () => {
  const vaults = vaultFiles.parseRegistry(JSON.stringify({
    vaults: {
      abc: { path: "/notes/Work", ts: 1_700_000_000_000, open: true },
      "/notes/Home": { ts: 1_600_000_000_000 },
    },
  }));
  assertEquals(vaults.map((vault) => vault.name), ["Home", "Work"]);
  assertEquals(vaults[1].open, true);
  assertEquals(vaults[1].path, "/notes/Work");
  assertEquals(vaults[0].lastOpened, new Date(1_600_000_000_000).toISOString());
});

Deno.test("vault selection prefers a name, then the open vault, then the only vault", () => {
  const vaults = [
    { name: "Home", path: "/notes/Home", open: false, lastOpened: null },
    { name: "Work", path: "/notes/Work", open: true, lastOpened: null },
  ];
  assertEquals(vaultFiles.chooseVault(vaults, "home").path, "/notes/Home");
  assertEquals(vaultFiles.chooseVault(vaults).path, "/notes/Work");
  assertEquals(
    vaultFiles.chooseVault([vaults[0]]).path,
    "/notes/Home",
  );
});

Deno.test("vault selection names the registered vaults when the choice is ambiguous", () => {
  const vaults = [
    { name: "Home", path: "/a", open: false, lastOpened: null },
    { name: "Work", path: "/b", open: false, lastOpened: null },
  ];
  assertThrows(
    () => vaultFiles.chooseVault(vaults),
    Error,
    "Home, Work",
  );
});

Deno.test("discover returns no vaults when the registry file is missing", async () => {
  const found = await vaultFiles.discover({
    os: "darwin",
    home: "/Users/me",
    readText: () => Promise.resolve(null),
  });
  assertEquals(found.found, false);
  assertEquals(found.vaults, []);
});

Deno.test("check passes without a configured vault and fails for a missing directory", async () => {
  assertEquals((await checks.vault.execute({})).pass, true);
  const missing = await checks.vault.execute({
    vaultPath: "/no/such/obsidian-vault",
  });
  assertEquals(missing.pass, false);
  assertStringIncludes(missing.errors[0], "does not exist");
});

Deno.test("write creates a note, leaves identical text in place, and refuses a different note", async () => {
  await withVault({}, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const created = await vaultFiles.write(
      vault,
      "folder/hello",
      "# Hello\n",
      false,
    );
    assertEquals(created.result, "created");
    assertEquals(created.note.path, "folder/hello.md");
    assertEquals(created.note.title, "Hello");
    const again = await vaultFiles.write(
      vault,
      "folder/hello.md",
      "# Hello\n",
      false,
    );
    assertEquals(again.result, "unchanged");
    await assertRejects(
      () => vaultFiles.write(vault, "folder/hello.md", "# Changed\n", false),
      Error,
      "overwrite",
    );
    const replaced = await vaultFiles.write(
      vault,
      "folder/hello.md",
      "# Changed\n",
      true,
    );
    assertEquals(replaced.result, "updated");
    assertEquals(replaced.note.title, "Changed");
  });
});

Deno.test("read uses the on-disk spelling of a note", async () => {
  await withVault({ "note.md": "body\n" }, async (root) => {
    let folds = true;
    try {
      await Deno.stat(path.join(root, "Note.md"));
    } catch {
      folds = false;
    }
    if (!folds) return;
    const vault = await vaultFiles.open({ vaultPath: root });
    const lower = await vaultFiles.read(vault, "note.md");
    const upper = await vaultFiles.read(vault, "Note");
    assertEquals(upper.path, "note.md");
    assertEquals(lower.path, upper.path);
  });
});

Deno.test("paths that leave the vault or enter a hidden folder are refused", async () => {
  await withVault({ "note.md": "ok\n" }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    await assertRejects(
      () => vaultFiles.read(vault, "../note.md"),
      Error,
      "parent",
    );
    await assertRejects(
      () => vaultFiles.read(vault, ".obsidian/app.json"),
      Error,
      "hidden",
    );
    await assertRejects(
      () => vaultFiles.read(vault, "/etc/passwd"),
      Error,
      "relative",
    );
  });
});

Deno.test("a symlink that leaves the vault is refused", async () => {
  const outside = await Deno.makeTempDir({ prefix: "obsidian-outside-" });
  try {
    await Deno.writeTextFile(path.join(outside, "secret.md"), "secret\n");
    await withVault({ "note.md": "inside\n" }, async (root) => {
      await Deno.symlink(
        path.join(outside, "secret.md"),
        path.join(root, "secret.md"),
      );
      await Deno.symlink(outside, path.join(root, "linked"));
      const vault = await vaultFiles.open({ vaultPath: root });
      await assertRejects(
        () => vaultFiles.read(vault, "secret.md"),
        Error,
        "symlink",
      );
      const listed = await vaultFiles.list(vault, undefined, 50);
      assertEquals(listed.notes.map((note) => note.path), ["note.md"]);
    });
  } finally {
    await Deno.remove(outside, { recursive: true });
  }
});

Deno.test("read returns frontmatter, tags, and wikilinks", async () => {
  const note = [
    "---",
    "title: Garden",
    "draft: false",
    "tags:",
    "  - plants",
    "---",
    "# Garden",
    "",
    "See [[Watering]] and #soil.",
    "```",
    "#not-a-tag",
    "```",
    "",
  ].join("\n");
  await withVault({ "garden.md": note }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const read = await vaultFiles.read(vault, "garden");
    assertEquals(read.title, "Garden");
    assertEquals(read.tags, ["plants", "soil"]);
    assertEquals(read.links, ["Watering"]);
    assertEquals(
      read.properties.find((property) => property.key === "draft")?.json,
      "false",
    );
    assertStringIncludes(read.body, "# Garden");
  });
});

Deno.test("list limit keeps the alphabetically first notes", async () => {
  await withVault({
    "m.md": "m\n",
    "z/b.md": "b\n",
    "a.md": "a\n",
  }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const listed = await vaultFiles.list(vault, undefined, 1);
    assertEquals(listed.notes.map((note) => note.path), ["a.md"]);
    assertEquals(listed.truncated, true);
  });
});

Deno.test("list skips hidden folders and non-markdown files", async () => {
  await withVault({
    "a.md": "a\n",
    "skip.txt": "no\n",
    ".obsidian/app.json": "{}\n",
    "nested/b.md": "b\n",
  }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const listed = await vaultFiles.list(vault, undefined, 50);
    assertEquals(listed.notes.map((note) => note.path), [
      "a.md",
      "nested/b.md",
    ]);
    const folder = await vaultFiles.list(vault, "nested", 50);
    assertEquals(folder.notes.map((note) => note.path), ["nested/b.md"]);
  });
});

Deno.test("delete moves a note into .trash and a second delete is unchanged", async () => {
  await withVault({ "folder/note.md": "body\n" }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const removed = await vaultFiles.delete(vault, "folder/note", false);
    assertEquals(removed.result, "deleted");
    assertEquals(removed.path, "folder/note.md");
    await assertRejects(
      () => Deno.stat(path.join(root, "folder", "note.md")),
      Deno.errors.NotFound,
    );
    assertEquals(
      await Deno.readTextFile(path.join(root, ".trash", "folder", "note.md")),
      "body\n",
    );
    const again = await vaultFiles.delete(vault, "folder/note.md", false);
    assertEquals(again.result, "unchanged");
  });
});

Deno.test("permanent delete removes the note", async () => {
  await withVault({ "note.md": "body\n" }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const removed = await vaultFiles.delete(vault, "note.md", true);
    assertEquals(removed.result, "deleted");
    await assertRejects(
      () => Deno.stat(path.join(root, "note.md")),
      Deno.errors.NotFound,
    );
    await assertRejects(
      () => Deno.stat(path.join(root, ".trash")),
      Deno.errors.NotFound,
    );
  });
});

Deno.test("append creates, then a repeat append is unchanged", async () => {
  await withVault({}, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const created = await vaultFiles.append(vault, "log.md", "one", "\n");
    assertEquals(created.result, "created");
    assertEquals(created.note.content, "one");
    const added = await vaultFiles.append(vault, "log.md", "two", "\n");
    assertEquals(added.result, "updated");
    assertEquals(added.note.content, "one\ntwo");
    const same = await vaultFiles.append(vault, "log.md", "two", "\n");
    assertEquals(same.result, "unchanged");
  });
});

Deno.test("search returns the matching line", async () => {
  await withVault({
    "a.md": "alpha\nbeta\n",
    "b.md": "BETA is here\n",
  }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const found = await vaultFiles.search(vault, "beta", undefined, 10);
    assertEquals(found.matches.map((match) => `${match.path}:${match.line}`), [
      "a.md:2",
      "b.md:1",
    ]);
  });
});

Deno.test("setProperties updates a value, keeps the body, and removes a null key", async () => {
  const note = "---\ntitle: Old\ndraft: true\n---\nBody stays.\n";
  await withVault({ "note.md": note }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const updated = await vaultFiles.setProperties(vault, "note.md", {
      title: "New",
      draft: null,
      tags: ["a", "b"],
    });
    assertEquals(updated.result, "updated");
    assertStringIncludes(updated.note.content, "title: New");
    assertStringIncludes(updated.note.content, "tags:");
    assertStringIncludes(updated.note.content, "Body stays.");
    assertEquals(updated.note.content.includes("draft:"), false);
    const same = await vaultFiles.setProperties(vault, "note.md", {
      title: "New",
    });
    assertEquals(same.result, "unchanged");
  });
});

Deno.test("setProperties keeps the last duplicate frontmatter key", async () => {
  const note = "---\ntitle: Old\ntitle: Kept\n---\nBody\n";
  await withVault({ "note.md": note }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const read = await vaultFiles.read(vault, "note.md");
    assertEquals(
      read.properties.find((property) => property.key === "title")?.json,
      JSON.stringify("Kept"),
    );
    const updated = await vaultFiles.setProperties(vault, "note.md", {
      title: "New",
    });
    assertEquals(updated.result, "updated");
    assertEquals(updated.note.content.match(/title:/g)?.length, 1);
    assertStringIncludes(updated.note.content, "title: New");
    assertEquals(updated.note.content.includes("title: Old"), false);
    assertStringIncludes(updated.note.content, "Body");
  });
});

Deno.test("a blank line inside a frontmatter list stays in the list", async () => {
  const note = "---\ntags:\n  - a\n\n  - b\n---\nBody\n";
  await withVault({ "note.md": note }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const read = await vaultFiles.read(vault, "note.md");
    assertEquals(
      read.properties.find((property) => property.key === "tags")?.json,
      JSON.stringify(["a", "b"]),
    );
    const updated = await vaultFiles.setProperties(vault, "note.md", {
      title: "Listed",
    });
    assertStringIncludes(updated.note.content, "- a");
    assertStringIncludes(updated.note.content, "- b");
  });
});

Deno.test("a list of mappings stays nested", async () => {
  const note = "---\npeople:\n  - name: Ada\n---\nBody\n";
  await withVault({ "note.md": note }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const read = await vaultFiles.read(vault, "note.md");
    assertEquals(read.nested, ["people"]);
    const updated = await vaultFiles.setProperties(vault, "note.md", {
      title: "People",
    });
    assertStringIncludes(updated.note.content, "name: Ada");
    await assertRejects(
      () => vaultFiles.setProperties(vault, "note.md", { people: "Ada" }),
      Error,
      "nested",
    );
  });
});

Deno.test("search finds a note past the first list page", async () => {
  const root = await Deno.makeTempDir({ prefix: "obsidian-search-" });
  try {
    const page = 5001;
    for (let index = 0; index < page; index++) {
      const name = `n${String(index).padStart(5, "0")}.md`;
      const text = index === page - 1 ? "unique-needle\n" : "x\n";
      await Deno.writeTextFile(path.join(root, name), text);
    }
    const vault = await vaultFiles.open({ vaultPath: root });
    const found = await vaultFiles.search(
      vault,
      "unique-needle",
      undefined,
      10,
    );
    assertEquals(found.matches.map((match) => match.path), ["n05000.md"]);
    assertEquals(found.truncated, false);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("setProperties refuses to flatten a nested property", async () => {
  const note = "---\nauthor:\n  name: Ada\n---\nBody\n";
  await withVault({ "note.md": note }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const read = await vaultFiles.read(vault, "note.md");
    assertEquals(read.nested, ["author"]);
    await assertRejects(
      () => vaultFiles.setProperties(vault, "note.md", { author: "Ada" }),
      Error,
      "nested",
    );
    assertEquals(await Deno.readTextFile(path.join(root, "note.md")), note);
  });
});

Deno.test("daily note uses the plugin folder and format", async () => {
  await withVault({
    ".obsidian/daily-notes.json": JSON.stringify({
      folder: "Daily",
      format: "YYYY-MM-DD",
      template: "Templates/Day",
    }),
    "Templates/Day.md": "# {{title}}\n\n{{date}} at {{time}}\n",
  }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    await assertRejects(
      () => vaultFiles.daily(vault, { date: "2026-12-16", create: false }),
      Error,
      "Daily/2026-12-16.md",
    );
    const created = await vaultFiles.daily(vault, {
      date: "2026-12-16",
      create: true,
      now: new Date(2026, 11, 16, 9, 5),
    });
    assertEquals(created.result, "created");
    assertEquals(created.note.path, "Daily/2026-12-16.md");
    assertStringIncludes(created.note.content, "# 2026-12-16");
    assertStringIncludes(created.note.content, "at 09:05");
    const again = await vaultFiles.daily(vault, { date: "2026-12-16" });
    assertEquals(again.result, "unchanged");
  });
});

Deno.test("daily writes supplied content over an existing note", async () => {
  await withVault({ "2026-12-16.md": "# Old\n" }, async (root) => {
    const vault = await vaultFiles.open({ vaultPath: root });
    const same = await vaultFiles.daily(vault, {
      date: "2026-12-16",
      content: "# Old\n",
    });
    assertEquals(same.result, "unchanged");
    const updated = await vaultFiles.daily(vault, {
      date: "2026-12-16",
      content: "# New\n",
    });
    assertEquals(updated.result, "updated");
    assertEquals(updated.note.content, "# New\n");
  });
});

Deno.test("daily format override replaces the plugin format", () => {
  assertEquals(
    vaultFiles.formatDaily(new Date(2026, 11, 16), "YYYYMMDD"),
    "20261216",
  );
  assertThrows(
    () => vaultFiles.formatDaily(new Date(2026, 11, 16), "YYYY-MMMM"),
    Error,
    "not supported",
  );
});

Deno.test("read logs when it starts and does not log the note text", async () => {
  await withVault({ "Hello.md": "secret body\n" }, async (root) => {
    const { context } = createModelTestContext({
      globalArgs: { vaultPath: root },
    });
    const messages: string[] = [];
    (context as {
      logger?: {
        info: (message: string, props?: Record<string, unknown>) => void;
      };
    })
      .logger = {
        info: (message) => messages.push(message),
      };
    await methods.read.execute({ file: "Hello.md" }, context);
    assertEquals(messages[0], "Reading note {path}");
    assertEquals(
      messages.some((message) => message.includes("secret body")),
      false,
    );
  });
});

Deno.test("read records the note on the behavior", async () => {
  await withVault({ "Hello.md": "# Hello\n\n[[Other]]\n" }, async (root) => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: { vaultPath: root },
    });
    await methods.read.execute({ file: "Hello" }, context);
    const written = getWrittenResources();
    assertEquals(written.length, 1);
    assertEquals(written[0].specName, "note");
    assertEquals(written[0].data.title, "Hello");
    assertEquals(written[0].data.links, ["Other"]);
  });
});

Deno.test("vaults records one resource per registry entry and drops a missing one", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: {},
    definition: { name: "obsidian-vault" },
  });
  await methods.vaults.execute({
    _discover: () =>
      Promise.resolve([
        { name: "Home", path: "/notes/Home", open: true, lastOpened: null },
        { name: "Old", path: "/notes/Old", open: false, lastOpened: null },
      ]),
  }, context);
  const first = getWrittenResources();
  assertEquals(first.length, 2);
  assertEquals(
    first.every((item: { specName: string }) => item.specName === "vault"),
    true,
  );

  const mutable = context as {
    readModelData?: (
      modelName: string,
      specName?: string,
    ) => Promise<Array<{ name: string }>>;
    deleteResource?: (name: string) => Promise<void>;
  };
  mutable.readModelData = () =>
    Promise.resolve(
      first.map((item: { name: string }) => ({ name: item.name })),
    );
  const deleted: string[] = [];
  mutable.deleteResource = (name: string) => {
    deleted.push(name);
    return Promise.resolve();
  };
  await methods.vaults.execute({
    _discover: () =>
      Promise.resolve([
        { name: "Home", path: "/notes/Home", open: true, lastOpened: null },
      ]),
  }, context);
  assertEquals(deleted.length, 1);
});
