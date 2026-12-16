/**
 * Read and update a local Obsidian vault from its folder.
 *
 * Obsidian keeps each vault as a directory of Markdown files and records those
 * directories in a registry on this machine. Methods resolve a vault from an
 * absolute path or from that registry, then read and write notes inside it.
 * Hidden folders, including `.obsidian`, stay out of note paths. A symlink that
 * leaves the vault is refused.
 *
 * @module
 */
import path from "node:path";
import { z } from "npm:zod@4.1.12";

const MAX_BYTES = 1_000_000;
const DEFAULT_LIST_LIMIT = 500;
const MAX_LIST_LIMIT = 5_000;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 500;

const GlobalArgsSchema = z.object({
  vaultPath: z.string().min(1).optional().describe(
    "Absolute path to the vault directory. A leading ~ is expanded. Overrides vaultName and the Obsidian registry.",
  ),
  vaultName: z.string().min(1).optional().describe(
    "Folder name of a vault in Obsidian's registry on this machine. Used when vaultPath is omitted.",
  ),
  dailyFolder: z.string().optional().describe(
    "Folder for daily notes, relative to the vault. Overrides the Daily notes plugin. An empty string uses the vault root.",
  ),
  dailyFormat: z.string().min(1).optional().describe(
    "Daily note file name pattern. Tokens are YYYY, MM, and DD. Separators are - _ . / and space. Overrides the Daily notes plugin.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const PropertyValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string()),
]);

type PropertyValue = z.infer<typeof PropertyValueSchema>;

const VaultSchema = z.object({
  name: z.string(),
  path: z.string(),
  open: z.boolean(),
  exists: z.boolean(),
  lastOpened: z.string().nullable(),
  fetchedAt: z.string(),
});

const PropertySchema = z.object({
  key: z.string(),
  json: z.string(),
});

const NoteSchema = z.object({
  vaultPath: z.string(),
  vaultName: z.string(),
  path: z.string(),
  title: z.string(),
  content: z.string(),
  body: z.string(),
  properties: z.array(PropertySchema),
  nested: z.array(z.string()),
  tags: z.array(z.string()),
  links: z.array(z.string()),
  bytes: z.number().int().nonnegative(),
  modifiedAt: z.string().nullable(),
  fetchedAt: z.string(),
});

const CatalogNoteSchema = z.object({
  path: z.string(),
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  modifiedAt: z.string().nullable(),
});

const CatalogSchema = z.object({
  vaultPath: z.string(),
  vaultName: z.string(),
  folder: z.string().nullable(),
  count: z.number().int().nonnegative(),
  truncated: z.boolean(),
  notes: z.array(CatalogNoteSchema),
  fetchedAt: z.string(),
});

const SearchMatchSchema = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  excerpt: z.string(),
});

const SearchSchema = z.object({
  vaultPath: z.string(),
  vaultName: z.string(),
  query: z.string(),
  folder: z.string().nullable(),
  count: z.number().int().nonnegative(),
  truncated: z.boolean(),
  skipped: z.number().int().nonnegative(),
  matches: z.array(SearchMatchSchema),
  fetchedAt: z.string(),
});

const ChangeSchema = z.object({
  action: z.enum(["write", "append", "setProperties", "daily", "delete"]),
  path: z.string(),
  result: z.enum(["created", "updated", "unchanged", "deleted"]),
  vaultPath: z.string(),
  fetchedAt: z.string(),
});

type VaultRecord = z.infer<typeof VaultSchema>;
type NoteRecord = z.infer<typeof NoteSchema>;
type CatalogRecord = z.infer<typeof CatalogSchema>;
type SearchRecord = z.infer<typeof SearchSchema>;
type ChangeRecord = z.infer<typeof ChangeSchema>;

/** A vault entry read from Obsidian's registry, before the directory is checked. */
export type DiscoveredVault = {
  name: string;
  path: string;
  open: boolean;
  lastOpened: string | null;
};

/** An opened vault directory. `rootReal` is the symlink-resolved path. */
export type OpenedVault = {
  rootReal: string;
  name: string;
  path: string;
};

type Discovery = {
  registryPath: string;
  found: boolean;
  vaults: DiscoveredVault[];
};

type NoteFile = Omit<NoteRecord, "vaultPath" | "vaultName" | "fetchedAt">;

type Mutation = ChangeRecord["result"];

type Env = Record<string, string | undefined>;

type DiscoverDeps = {
  os?: string;
  home?: string;
  env?: Env;
  readText?: (file: string) => Promise<string | null>;
};

type Target = { vaultPath?: string; vaultName?: string };

type DailyOptions = Target & {
  date?: string;
  create?: boolean;
  content?: string;
  dailyFolder?: string;
  dailyFormat?: string;
  now?: Date;
};

type StoredRow = { name: string; attributes?: Record<string, unknown> };

type Ctx = {
  globalArgs: GlobalArgs;
  definition?: { name: string };
  logger?: { info: (message: string, props?: Record<string, unknown>) => void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  deleteResource?: (name: string) => Promise<void>;
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<StoredRow[]>;
};

type Block = { key: string; start: number; end: number };
type ParsedValue =
  | string
  | number
  | boolean
  | null
  | Array<string | number | boolean | null>;
type ParsedBlock = { kind: "value"; value: ParsedValue } | { kind: "nested" };

const TargetFields = {
  vaultPath: z.string().min(1).optional().describe(
    "Vault directory for this call. Overrides the behavior's vaultPath.",
  ),
  vaultName: z.string().min(1).optional().describe(
    "Registered vault folder name for this call. Used when this call omits vaultPath.",
  ),
};

function hashKey(value: string): string {
  let a = 0x811c9dc5;
  let b = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    a ^= code;
    a = Math.imul(a, 0x01000193);
    b ^= code + i;
    b = Math.imul(b, 0x01000193);
  }
  return (a >>> 0).toString(16).padStart(8, "0") +
    (b >>> 0).toString(16).padStart(8, "0");
}

function instanceKey(relativePath: string): string {
  const slug = relativePath
    .replace(/\.md$/i, "")
    .replaceAll("/", "-")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");
  const hash = hashKey(relativePath);
  if (slug.length === 0 || slug.length > 60) return hash;
  return `${slug}-${hash}`;
}

function baseName(vaultPath: string): string {
  const normalized = vaultPath.replaceAll("\\", "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  const name = index === -1 ? normalized : normalized.slice(index + 1);
  return name || vaultPath;
}

function looksAbsolute(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith("\\\\");
}

function homeDir(): string {
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE");
  if (!home) {
    throw new Error("HOME is not set, so a ~ vault path cannot be expanded.");
  }
  return home;
}

function expandVaultPath(input: string): string {
  if (input === "~") return homeDir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(homeDir(), input.slice(2));
  }
  if (!path.isAbsolute(input)) {
    throw new Error("vaultPath must be an absolute path.");
  }
  return input;
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative));
}

function confine(portable: string): string {
  if (portable.includes("\0")) {
    throw new Error("A vault path cannot contain a null byte.");
  }
  if (portable.startsWith("/") || /^[A-Za-z]:/.test(portable)) {
    throw new Error("Pass a path relative to the vault.");
  }
  const parts = portable.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("A vault path cannot contain empty or parent segments.");
  }
  if (parts.some((part) => part.startsWith("."))) {
    throw new Error("A vault path cannot enter a hidden folder.");
  }
  return parts.join("/");
}

function notePath(input: string): string {
  const portable = input.replaceAll("\\", "/").trim();
  if (!portable) throw new Error("A note path is required.");
  const withExt = portable.toLowerCase().endsWith(".md")
    ? portable
    : `${portable}.md`;
  return confine(withExt);
}

function folderPath(input: string | undefined): string | null {
  if (input === undefined || input.trim() === "") return null;
  const portable = input.replaceAll("\\", "/").replace(/\/+$/, "").trim();
  if (!portable) return null;
  return confine(portable);
}

function registryPath(os: string, home: string, env: Env): string {
  if (os === "windows") {
    const appData = env.APPDATA ?? path.win32.join(home, "AppData", "Roaming");
    return path.win32.join(appData, "obsidian", "obsidian.json");
  }
  if (os === "darwin") {
    return path.posix.join(
      home,
      "Library",
      "Application Support",
      "obsidian",
      "obsidian.json",
    );
  }
  const config = env.XDG_CONFIG_HOME ?? path.posix.join(home, ".config");
  return path.posix.join(config, "obsidian", "obsidian.json");
}

function lastOpened(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function parseRegistry(text: string): DiscoveredVault[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Obsidian's vault registry is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || !("vaults" in parsed)) return [];
  const vaults = (parsed as { vaults: unknown }).vaults;
  if (!vaults || typeof vaults !== "object") return [];
  const found: DiscoveredVault[] = [];
  for (const [key, value] of Object.entries(vaults)) {
    const entry = value && typeof value === "object"
      ? value as Record<string, unknown>
      : {};
    const fromField = typeof entry.path === "string" ? entry.path : "";
    const vaultPath = fromField || (looksAbsolute(key) ? key : "");
    if (!vaultPath) continue;
    found.push({
      name: baseName(vaultPath),
      path: vaultPath,
      open: entry.open === true,
      lastOpened: lastOpened(entry.ts),
    });
  }
  found.sort((a, b) =>
    a.name.localeCompare(b.name) || a.path.localeCompare(b.path)
  );
  return found;
}

function chooseVault(
  vaults: DiscoveredVault[],
  vaultName?: string,
): DiscoveredVault {
  if (vaultName) {
    const exact = vaults.filter((vault) => vault.name === vaultName);
    const matches = exact.length > 0
      ? exact
      : vaults.filter((vault) =>
        vault.name.toLowerCase() === vaultName.toLowerCase()
      );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(
        `More than one registered vault is named ${vaultName}. Set vaultPath to the directory you want.`,
      );
    }
    const names = vaults.map((vault) => vault.name).join(", ");
    throw new Error(
      names
        ? `No registered vault is named ${vaultName}. Registered vaults: ${names}.`
        : `No registered vault is named ${vaultName}. Obsidian's registry has no vaults.`,
    );
  }
  const openVaults = vaults.filter((vault) => vault.open);
  if (openVaults.length === 1) return openVaults[0];
  if (vaults.length === 1) return vaults[0];
  if (openVaults.length > 1) {
    throw new Error(
      "More than one Obsidian vault is open. Set vaultPath or vaultName.",
    );
  }
  if (vaults.length > 1) {
    throw new Error(
      `Set vaultPath or vaultName. Registered vaults: ${
        vaults.map((vault) => vault.name).join(", ")
      }.`,
    );
  }
  throw new Error(
    "Obsidian's registry has no vaults. Set vaultPath to the vault directory.",
  );
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(file);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function discover(deps: DiscoverDeps = {}): Promise<Discovery> {
  const os = deps.os ?? Deno.build.os;
  const env = deps.env ?? (deps.home ? {} : {
    HOME: Deno.env.get("HOME") ?? undefined,
    USERPROFILE: Deno.env.get("USERPROFILE") ?? undefined,
    APPDATA: Deno.env.get("APPDATA") ?? undefined,
    XDG_CONFIG_HOME: Deno.env.get("XDG_CONFIG_HOME") ?? undefined,
  });
  const home = deps.home ?? env.HOME ?? env.USERPROFILE ?? "";
  if (!home) {
    throw new Error(
      "HOME is not set, so Obsidian's vault registry cannot be found.",
    );
  }
  const file = registryPath(os, home, env);
  const text = deps.readText
    ? await deps.readText(file)
    : await readOptional(file);
  if (text === null) return { registryPath: file, found: false, vaults: [] };
  return { registryPath: file, found: true, vaults: parseRegistry(text) };
}

async function directoryReal(abs: string): Promise<string> {
  try {
    const info = await Deno.stat(abs);
    if (!info.isDirectory) {
      throw new Error(`Vault path is not a directory: ${abs}`);
    }
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(`Vault directory does not exist: ${abs}`);
    }
    throw error;
  }
  return await Deno.realPath(abs);
}

async function openVault(input: Target): Promise<OpenedVault> {
  if (input.vaultPath) {
    const abs = await directoryReal(expandVaultPath(input.vaultPath));
    return { rootReal: abs, name: baseName(abs), path: abs };
  }
  const discovery = await discover();
  if (!discovery.found && !input.vaultName) {
    throw new Error(
      `Obsidian's vault registry was not found at ${discovery.registryPath}. Set vaultPath to the vault directory.`,
    );
  }
  const chosen = chooseVault(discovery.vaults, input.vaultName);
  const abs = await directoryReal(chosen.path);
  return { rootReal: abs, name: baseName(abs), path: abs };
}

type NameIndex = {
  exact: Map<string, string>;
  folded: Map<string, string[]>;
};

async function nameIndex(
  directory: string,
  cache: Map<string, NameIndex>,
): Promise<NameIndex> {
  const found = cache.get(directory);
  if (found) return found;
  const exact = new Map<string, string>();
  const folded = new Map<string, string[]>();
  for await (const entry of Deno.readDir(directory)) {
    exact.set(entry.name, entry.name);
    const key = entry.name.toLowerCase();
    const list = folded.get(key);
    if (list) list.push(entry.name);
    else folded.set(key, [entry.name]);
  }
  const index = { exact, folded };
  cache.set(directory, index);
  return index;
}

function lookupName(index: NameIndex, name: string): string | null {
  const exact = index.exact.get(name);
  if (exact) return exact;
  const matches = index.folded.get(name.toLowerCase()) ?? [];
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`More than one vault entry matches ${name}.`);
  }
  return null;
}

async function resolveInside(
  rootReal: string,
  relativePath: string,
  mustExist: boolean,
  cache: Map<string, NameIndex> = new Map(),
): Promise<{ abs: string; relativePath: string }> {
  const parts = relativePath.split("/");
  const canonical: string[] = [];
  let current = rootReal;
  for (let index = 0; index < parts.length; index++) {
    const matched = lookupName(await nameIndex(current, cache), parts[index]);
    if (matched === null) {
      if (mustExist) throw new Error(`Note not found: ${relativePath}`);
      const rest = parts.slice(index);
      return {
        abs: path.join(current, ...rest),
        relativePath: canonical.concat(rest).join("/"),
      };
    }
    canonical.push(matched);
    const next = path.join(current, matched);
    let info: Deno.FileInfo;
    try {
      info = await Deno.lstat(next);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        if (mustExist) throw new Error(`Note not found: ${relativePath}`);
        const rest = parts.slice(index + 1);
        return {
          abs: path.join(next, ...rest),
          relativePath: canonical.concat(rest).join("/"),
        };
      }
      throw error;
    }
    if (info.isSymlink) {
      let real: string;
      try {
        real = await Deno.realPath(next);
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) {
          throw new Error(
            `Note path follows a broken symlink: ${relativePath}`,
          );
        }
        throw error;
      }
      if (!inside(rootReal, real)) {
        throw new Error(
          `Note path follows a symlink outside the vault: ${relativePath}`,
        );
      }
      current = real;
      continue;
    }
    current = next;
  }
  if (!inside(rootReal, current)) {
    throw new Error("Note path resolves outside the vault.");
  }
  return { abs: current, relativePath: canonical.join("/") };
}

async function readVaultText(abs: string): Promise<{
  text: string;
  bytes: number;
  modifiedAt: string | null;
}> {
  const info = await Deno.lstat(abs);
  if (info.isSymlink) {
    const real = await Deno.realPath(abs);
    return await readVaultText(real);
  }
  if (info.isDirectory) throw new Error("That path is a folder.");
  if (info.size > MAX_BYTES) {
    throw new Error(`Note is larger than ${MAX_BYTES} bytes.`);
  }
  try {
    const text = await Deno.readTextFile(abs);
    return {
      text,
      bytes: info.size,
      modifiedAt: info.mtime ? info.mtime.toISOString() : null,
    };
  } catch (error) {
    if (error instanceof Deno.errors.InvalidData) {
      throw new Error("Note is not valid UTF-8.");
    }
    throw error;
  }
}

async function writeAtomic(abs: string, content: string): Promise<void> {
  const directory = path.dirname(abs);
  await Deno.mkdir(directory, { recursive: true });
  const temporary = path.join(
    directory,
    `.${path.basename(abs)}.${crypto.randomUUID()}.tmp`,
  );
  try {
    await Deno.writeTextFile(temporary, content);
    await Deno.rename(temporary, abs);
  } catch (error) {
    await Deno.remove(temporary).catch(() => {});
    throw error;
  }
}

function splitFrontmatter(
  content: string,
): { yaml: string | null; body: string } {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { yaml: null, body: text };
  const yaml = match[1].replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  return { yaml, body: text.slice(match[0].length) };
}

function yamlLines(yaml: string): string[] {
  if (!yaml) return [];
  const lines = yaml.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function findBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (!match) continue;
    let end = i + 1;
    while (end < lines.length) {
      const line = lines[end];
      if (line.trim() === "") {
        let look = end + 1;
        while (look < lines.length && lines[look].trim() === "") look++;
        if (look < lines.length && /^\s/.test(lines[look])) {
          end = look;
          continue;
        }
        break;
      }
      if (/^[A-Za-z_][\w-]+:/.test(line)) break;
      if (/^\s/.test(line)) {
        end++;
        continue;
      }
      break;
    }
    blocks.push({ key: match[1], start: i, end });
    i = end - 1;
  }
  return blocks;
}

function parseScalar(raw: string): string | number | boolean | null {
  if (raw === "" || raw === "~" || /^null$/i.test(raw)) return null;
  if (/^true$/i.test(raw)) return true;
  if (/^false$/i.test(raw)) return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) return Number(raw);
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : raw;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replaceAll("''", "'");
  }
  return raw;
}

function parseFlow(inner: string): Array<string | number | boolean | null> {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") {
          current += "'";
          i++;
          continue;
        }
        quote = null;
      }
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.map((part) => parseScalar(part));
}

function parseBlock(lines: string[]): ParsedBlock {
  const header = lines[0]?.match(/^[A-Za-z_][\w-]*:(.*)$/);
  if (!header) return { kind: "nested" };
  const inline = header[1].trim();
  const rest = lines.slice(1).filter((line) => line.trim() !== "");
  if (rest.length === 0) {
    if (inline.startsWith("{")) return { kind: "nested" };
    if (inline.startsWith("[") && inline.endsWith("]")) {
      return { kind: "value", value: parseFlow(inline.slice(1, -1)) };
    }
    return { kind: "value", value: parseScalar(inline) };
  }
  if (inline) return { kind: "nested" };
  const items: Array<string | number | boolean | null> = [];
  for (const line of rest) {
    const item = line.match(/^\s+-\s?(.*)$/);
    if (!item) return { kind: "nested" };
    const raw = item[1].trim();
    if (sequenceItemIsNested(raw)) return { kind: "nested" };
    items.push(parseScalar(raw));
  }
  return { kind: "value", value: items };
}

function sequenceItemIsNested(raw: string): boolean {
  if (
    raw.startsWith('"') || raw.startsWith("'") || raw.startsWith("[") ||
    raw.startsWith("{")
  ) {
    return false;
  }
  return /:(?:\s|$)/.test(raw);
}

function yamlString(value: string): string {
  if (
    value === "" ||
    /[:#{}[\],&*!|>'"%@`]/.test(value) ||
    /^\s|\s$/.test(value) ||
    /^(?:true|false|null|yes|no|~|y|n)$/i.test(value) ||
    /^-?\d/.test(value) ||
    /[\n\r]/.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function renderProperty(key: string, value: PropertyValue): string[] {
  if (value === null) return [];
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Property ${key} must be a finite number.`);
    }
    return [`${key}: ${value}`];
  }
  if (typeof value === "boolean") return [`${key}: ${value}`];
  if (typeof value === "string") return [`${key}: ${yamlString(value)}`];
  if (value.length === 0) return [`${key}: []`];
  return [`${key}:`, ...value.map((item) => `  - ${yamlString(item)}`)];
}

function assertPropertyKey(key: string): void {
  if (!/^[A-Za-z_][\w-]*$/.test(key)) {
    throw new Error(`Property name is not allowed: ${key}`);
  }
}

function assertPropertyValue(key: string, value: PropertyValue): void {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error(`Property ${key} must be a finite number.`);
  }
  if (Array.isArray(value) && value.some((item) => typeof item !== "string")) {
    throw new Error(`Property ${key} must be a list of strings.`);
  }
}

function joinFrontmatter(lines: string[], body: string): string {
  const yaml = lines.join("\n").trim();
  if (!yaml) return body;
  return `---\n${yaml}\n---\n${body}`;
}

function applyProperties(
  content: string,
  updates: Record<string, PropertyValue>,
): { content: string; changed: boolean } {
  for (const [key, value] of Object.entries(updates)) {
    assertPropertyKey(key);
    assertPropertyValue(key, value);
  }
  const split = splitFrontmatter(content);
  const lines = yamlLines(split.yaml ?? "");
  const blocks = findBlocks(lines);
  const replacements: Array<{ start: number; end: number; lines: string[] }> =
    [];
  const additions: string[] = [];
  for (const [key, value] of Object.entries(updates)) {
    const matches = blocks.filter((item) => item.key === key);
    const block = matches[matches.length - 1];
    if (!block) {
      if (value !== null) additions.push(...renderProperty(key, value));
      continue;
    }
    const earlier = matches.slice(0, -1);
    if (value === null) {
      for (const match of matches) {
        replacements.push({ start: match.start, end: match.end, lines: [] });
      }
      continue;
    }
    const parsed = parseBlock(lines.slice(block.start, block.end));
    if (parsed.kind === "nested") {
      throw new Error(
        `Property ${key} is nested YAML. Edit that note directly, or remove it by setting ${key} to null.`,
      );
    }
    const same = JSON.stringify(parsed.value) === JSON.stringify(value);
    if (same && earlier.length === 0) continue;
    if (!same) {
      replacements.push({
        start: block.start,
        end: block.end,
        lines: renderProperty(key, value),
      });
    }
    for (const match of earlier) {
      replacements.push({ start: match.start, end: match.end, lines: [] });
    }
  }
  if (replacements.length === 0 && additions.length === 0) {
    return { content, changed: false };
  }
  const nextLines = [...lines];
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    nextLines.splice(
      replacement.start,
      replacement.end - replacement.start,
      ...replacement.lines,
    );
  }
  nextLines.push(...additions);
  const next = joinFrontmatter(nextLines, split.body);
  if (next === content) return { content, changed: false };
  return { content: next, changed: true };
}

function propertiesOf(content: string): {
  properties: Array<{ key: string; json: string }>;
  nested: string[];
} {
  const split = splitFrontmatter(content);
  const lines = yamlLines(split.yaml ?? "");
  const chosen = new Map<string, { nested: boolean; json: string }>();
  for (const block of findBlocks(lines)) {
    const parsed = parseBlock(lines.slice(block.start, block.end));
    if (parsed.kind === "nested") {
      chosen.set(block.key, { nested: true, json: "" });
      continue;
    }
    chosen.set(block.key, {
      nested: false,
      json: JSON.stringify(parsed.value),
    });
  }
  const properties: Array<{ key: string; json: string }> = [];
  const nested: string[] = [];
  for (const [key, value] of chosen) {
    if (value.nested) nested.push(key);
    else properties.push({ key, json: value.json });
  }
  return { properties, nested };
}

function addTagValue(tags: Set<string>, value: unknown): void {
  if (typeof value === "string") {
    for (const part of value.split(",")) {
      const tag = part.trim().replace(/^#/, "");
      if (tag) tags.add(tag);
    }
    return;
  }
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item !== "string") continue;
    const tag = item.trim().replace(/^#/, "");
    if (tag) tags.add(tag);
  }
}

function tagsOf(
  body: string,
  properties: Array<{ key: string; json: string }>,
): string[] {
  const tags = new Set<string>();
  for (const property of properties) {
    if (property.key !== "tags" && property.key !== "tag") continue;
    try {
      addTagValue(tags, JSON.parse(property.json));
    } catch {
      continue;
    }
  }
  const source = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  for (const line of source.split("\n")) {
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    const text = heading ? heading[1] : line;
    for (const match of text.matchAll(/(^|[\s([{])#([\p{L}\p{N}_/-]+)/gu)) {
      const tag = match[2].replace(/\/+$/, "");
      if (tag) tags.add(tag);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

function linksOf(content: string): string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  for (
    const match of content.matchAll(
      /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g,
    )
  ) {
    const target = match[1].trim();
    if (!target || seen.has(target)) continue;
    seen.add(target);
    links.push(target);
  }
  return links;
}

function titleOf(relativePath: string, body: string): string {
  const heading = body.match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim();
  const base = relativePath.split("/").pop() ?? relativePath;
  return base.replace(/\.md$/i, "");
}

function describeNote(
  relativePath: string,
  content: string,
  bytes: number,
  modifiedAt: string | null,
): NoteFile {
  const split = splitFrontmatter(content);
  const { properties, nested } = propertiesOf(content);
  let title = titleOf(relativePath, split.body);
  const titled = properties.find((property) => property.key === "title");
  if (titled) {
    try {
      const value = JSON.parse(titled.json);
      if (typeof value === "string" && value.trim()) title = value.trim();
    } catch {
      title = titleOf(relativePath, split.body);
    }
  }
  return {
    path: relativePath,
    title,
    content,
    body: split.body,
    properties,
    nested,
    tags: tagsOf(split.body, properties),
    links: linksOf(content),
    bytes,
    modifiedAt,
  };
}

async function readPresent(abs: string): Promise<string | null> {
  try {
    return (await readVaultText(abs)).text;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function readNote(vault: OpenedVault, file: string): Promise<NoteFile> {
  const resolved = await resolveInside(vault.rootReal, notePath(file), true);
  const read = await readVaultText(resolved.abs);
  return describeNote(
    resolved.relativePath,
    read.text,
    read.bytes,
    read.modifiedAt,
  );
}

async function listNotes(
  vault: OpenedVault,
  folder: string | undefined,
  limit: number,
): Promise<{ notes: z.infer<typeof CatalogNoteSchema>[]; truncated: boolean }> {
  const relativeFolder = folderPath(folder);
  const start = relativeFolder
    ? (await resolveInside(vault.rootReal, relativeFolder, true)).abs
    : vault.rootReal;
  const startInfo = await Deno.stat(start);
  if (!startInfo.isDirectory) {
    throw new Error(`Folder is not a directory: ${relativeFolder}`);
  }
  const notes: z.infer<typeof CatalogNoteSchema>[] = [];
  const seen = new Set<string>();

  async function walk(directory: string, prefix: string): Promise<void> {
    let real = directory;
    try {
      real = await Deno.realPath(directory);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return;
      throw error;
    }
    if (!inside(vault.rootReal, real) || seen.has(real)) return;
    seen.add(real);
    for await (const entry of Deno.readDir(real)) {
      if (entry.name.startsWith(".")) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(real, entry.name);
      if (entry.isSymlink) {
        let linked: string;
        try {
          linked = await Deno.realPath(abs);
        } catch {
          continue;
        }
        if (!inside(vault.rootReal, linked)) continue;
        const info = await Deno.stat(linked);
        if (info.isDirectory) {
          await walk(linked, relative);
          continue;
        }
        if (!entry.name.toLowerCase().endsWith(".md")) continue;
        notes.push({
          path: relative,
          name: entry.name.replace(/\.md$/i, ""),
          bytes: info.size,
          modifiedAt: info.mtime ? info.mtime.toISOString() : null,
        });
        continue;
      }
      if (entry.isDirectory) {
        await walk(abs, relative);
        continue;
      }
      if (!entry.isFile || !entry.name.toLowerCase().endsWith(".md")) continue;
      const info = await Deno.stat(abs);
      notes.push({
        path: relative,
        name: entry.name.replace(/\.md$/i, ""),
        bytes: info.size,
        modifiedAt: info.mtime ? info.mtime.toISOString() : null,
      });
    }
  }

  await walk(start, relativeFolder ?? "");
  notes.sort((a, b) => a.path.localeCompare(b.path));
  const capped = Math.max(limit, 1);
  const truncated = notes.length > capped;
  return { notes: notes.slice(0, capped), truncated };
}

async function searchNotes(
  vault: OpenedVault,
  query: string,
  folder: string | undefined,
  limit: number,
): Promise<
  {
    matches: z.infer<typeof SearchMatchSchema>[];
    truncated: boolean;
    skipped: number;
  }
> {
  const needle = query.trim();
  if (!needle) throw new Error("A search query is required.");
  if (needle.includes("\n") || needle.includes("\r")) {
    throw new Error("Search query must be a single line.");
  }
  const listed = await listNotes(vault, folder, Number.MAX_SAFE_INTEGER);
  const capped = Math.min(Math.max(limit, 1), MAX_SEARCH_LIMIT);
  const matches: z.infer<typeof SearchMatchSchema>[] = [];
  let skipped = 0;
  let truncated = listed.truncated;
  const folded = needle.toLocaleLowerCase();
  const cache = new Map<string, NameIndex>();
  for (const note of listed.notes) {
    if (matches.length > capped) break;
    const abs =
      (await resolveInside(vault.rootReal, note.path, true, cache)).abs;
    let info: Deno.FileInfo;
    try {
      info = await Deno.stat(abs);
    } catch {
      skipped++;
      continue;
    }
    if (info.size > MAX_BYTES) {
      skipped++;
      continue;
    }
    let text: string;
    try {
      text = await Deno.readTextFile(abs);
    } catch {
      skipped++;
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].toLocaleLowerCase().includes(folded)) continue;
      const trimmed = lines[index].trim();
      matches.push({
        path: note.path,
        line: index + 1,
        excerpt: trimmed.length <= 240 ? trimmed : `${trimmed.slice(0, 239)}…`,
      });
      if (matches.length > capped) {
        truncated = true;
        break;
      }
    }
  }
  if (matches.length > capped) truncated = true;
  return { matches: matches.slice(0, capped), truncated, skipped };
}

async function writeNote(
  vault: OpenedVault,
  file: string,
  content: string,
  overwrite: boolean,
): Promise<{ note: NoteFile; result: Mutation }> {
  if (new TextEncoder().encode(content).byteLength > MAX_BYTES) {
    throw new Error(`Note content is larger than ${MAX_BYTES} bytes.`);
  }
  const resolved = await resolveInside(vault.rootReal, notePath(file), false);
  const relativePath = resolved.relativePath;
  const abs = resolved.abs;
  const existing = await readPresent(abs);
  if (existing === null) {
    await writeAtomic(abs, content);
    const read = await readVaultText(abs);
    return {
      note: describeNote(relativePath, read.text, read.bytes, read.modifiedAt),
      result: "created",
    };
  }
  if (existing === content) {
    const read = await readVaultText(abs);
    return {
      note: describeNote(relativePath, read.text, read.bytes, read.modifiedAt),
      result: "unchanged",
    };
  }
  if (!overwrite) {
    throw new Error(
      `Note already exists: ${relativePath}. Pass overwrite to replace it.`,
    );
  }
  await writeAtomic(abs, content);
  const read = await readVaultText(abs);
  return {
    note: describeNote(relativePath, read.text, read.bytes, read.modifiedAt),
    result: "updated",
  };
}

async function appendNote(
  vault: OpenedVault,
  file: string,
  addition: string,
  separator: string,
): Promise<{ note: NoteFile; result: Mutation }> {
  if (!addition) throw new Error("Append content is required.");
  const resolved = await resolveInside(vault.rootReal, notePath(file), false);
  const relativePath = resolved.relativePath;
  const abs = resolved.abs;
  const existing = await readPresent(abs);
  if (existing === null) {
    return await writeNote(vault, relativePath, addition, false);
  }
  const suffix = existing.length === 0 || separator === ""
    ? addition
    : separator + addition;
  if (existing.endsWith(suffix) || existing === addition) {
    const read = await readVaultText(abs);
    return {
      note: describeNote(relativePath, read.text, read.bytes, read.modifiedAt),
      result: "unchanged",
    };
  }
  return await writeNote(vault, relativePath, existing + suffix, true);
}

async function setNoteProperties(
  vault: OpenedVault,
  file: string,
  properties: Record<string, PropertyValue>,
): Promise<{ note: NoteFile; result: Mutation }> {
  const resolved = await resolveInside(vault.rootReal, notePath(file), false);
  const relativePath = resolved.relativePath;
  const abs = resolved.abs;
  const present = await readPresent(abs);
  const found = present !== null;
  const existing = present ?? "";
  const applied = applyProperties(found ? existing : "", properties);
  if (!found && !applied.changed) {
    throw new Error(`Note not found: ${relativePath}`);
  }
  if (!applied.changed) {
    const read = await readVaultText(abs);
    return {
      note: describeNote(relativePath, read.text, read.bytes, read.modifiedAt),
      result: "unchanged",
    };
  }
  await writeAtomic(abs, applied.content);
  const read = await readVaultText(abs);
  return {
    note: describeNote(relativePath, read.text, read.bytes, read.modifiedAt),
    result: found ? "updated" : "created",
  };
}

function formatDaily(date: Date, format: string): string {
  if (!format.includes("YYYY")) {
    throw new Error("Daily note format must include YYYY.");
  }
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  let out = "";
  for (let i = 0; i < format.length;) {
    if (format.startsWith("YYYY", i)) {
      if (format[i + 4] === "Y") break;
      out += year;
      i += 4;
      continue;
    }
    if (format.startsWith("MM", i)) {
      if (format[i + 2] === "M") break;
      out += month;
      i += 2;
      continue;
    }
    if (format.startsWith("DD", i)) {
      if (format[i + 2] === "D") break;
      out += day;
      i += 2;
      continue;
    }
    const ch = format[i];
    if (ch === "-" || ch === "_" || ch === "." || ch === "/" || ch === " ") {
      out += ch;
      i += 1;
      continue;
    }
    break;
  }
  if (out.length === 0 || format.length !== consumedLength(format)) {
    throw new Error(
      "Daily note format can use YYYY, MM, and DD, with separators - _ . / or space. " +
        `This format is not supported: ${format}`,
    );
  }
  return out;
}

function consumedLength(format: string): number {
  let i = 0;
  while (i < format.length) {
    if (format.startsWith("YYYY", i) && format[i + 4] !== "Y") {
      i += 4;
      continue;
    }
    if (format.startsWith("MM", i) && format[i + 2] !== "M") {
      i += 2;
      continue;
    }
    if (format.startsWith("DD", i) && format[i + 2] !== "D") {
      i += 2;
      continue;
    }
    const ch = format[i];
    if (ch === "-" || ch === "_" || ch === "." || ch === "/" || ch === " ") {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function parseDay(value: string | undefined, now: Date): Date {
  if (!value) return now;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("date must be YYYY-MM-DD.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year || date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new Error("date must be a real calendar day.");
  }
  return date;
}

async function readInside(
  rootReal: string,
  relativePath: string,
): Promise<string | null> {
  const abs = path.join(rootReal, ...relativePath.split("/"));
  try {
    const real = await Deno.realPath(abs);
    if (!inside(rootReal, real)) return null;
    return await Deno.readTextFile(real);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function dailySettings(
  vault: OpenedVault,
  options: DailyOptions,
): Promise<{ folder: string; format: string; template: string | null }> {
  let folder = "";
  let format = "YYYY-MM-DD";
  let template: string | null = null;
  const raw = await readInside(vault.rootReal, ".obsidian/daily-notes.json");
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.folder === "string") folder = parsed.folder;
      if (typeof parsed.format === "string" && parsed.format.trim()) {
        format = parsed.format;
      }
      if (typeof parsed.template === "string" && parsed.template.trim()) {
        template = parsed.template;
      }
    } catch {
      throw new Error("Daily notes config is not valid JSON.");
    }
  }
  if (options.dailyFolder !== undefined) folder = options.dailyFolder;
  if (options.dailyFormat) format = options.dailyFormat;
  return {
    folder: folder.replaceAll("\\", "/").replace(/^\/+|\/+$/g, ""),
    format,
    template,
  };
}

function fillTemplate(template: string, title: string, when: Date): string {
  const time = `${String(when.getHours()).padStart(2, "0")}:${
    String(when.getMinutes()).padStart(2, "0")
  }`;
  return template
    .replaceAll("{{date}}", title)
    .replaceAll("{{title}}", title)
    .replaceAll("{{time}}", time);
}

async function dailyNote(
  vault: OpenedVault,
  options: DailyOptions,
): Promise<{ note: NoteFile; result: Mutation }> {
  const clock = options.now ?? new Date();
  const when = parseDay(options.date, clock);
  const settings = await dailySettings(vault, options);
  const name = formatDaily(when, settings.format);
  const resolved = await resolveInside(
    vault.rootReal,
    notePath(settings.folder ? `${settings.folder}/${name}` : name),
    false,
  );
  const relativePath = resolved.relativePath;
  const abs = resolved.abs;
  try {
    const read = await readVaultText(abs);
    if (options.content === undefined || options.content === read.text) {
      return {
        note: describeNote(
          relativePath,
          read.text,
          read.bytes,
          read.modifiedAt,
        ),
        result: "unchanged",
      };
    }
    return await writeNote(vault, relativePath, options.content, true);
  } catch (error) {
    const missing = error instanceof Deno.errors.NotFound ||
      (error instanceof Error &&
        error.message === `Note not found: ${relativePath}`);
    if (!missing) throw error;
    if (!options.create) {
      throw new Error(`Daily note does not exist: ${relativePath}`);
    }
  }
  let content = options.content;
  if (content === undefined && settings.template) {
    const templatePath = notePath(settings.template);
    const templateAbs =
      (await resolveInside(vault.rootReal, templatePath, true))
        .abs;
    content = fillTemplate(
      (await readVaultText(templateAbs)).text,
      name,
      clock,
    );
  }
  if (content === undefined) content = `# ${name}\n`;
  return await writeNote(vault, relativePath, content, false);
}

async function trashDirectory(rootReal: string): Promise<string> {
  const trash = path.join(rootReal, ".trash");
  try {
    const info = await Deno.lstat(trash);
    if (info.isSymlink) {
      const real = await Deno.realPath(trash);
      if (!inside(rootReal, real)) {
        throw new Error("Vault trash follows a symlink outside the vault.");
      }
      const realInfo = await Deno.stat(real);
      if (!realInfo.isDirectory) {
        throw new Error("Vault trash path is not a directory.");
      }
      return real;
    }
    if (!info.isDirectory) {
      throw new Error("Vault trash path is not a directory.");
    }
    return trash;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      await Deno.mkdir(trash);
      return trash;
    }
    throw error;
  }
}

async function deleteNote(
  vault: OpenedVault,
  file: string,
  permanent: boolean,
): Promise<{ path: string; result: "deleted" | "unchanged" }> {
  const resolved = await resolveInside(vault.rootReal, notePath(file), false);
  const present = await readPresent(resolved.abs);
  if (present === null) {
    return { path: resolved.relativePath, result: "unchanged" };
  }
  if (permanent) {
    await Deno.remove(resolved.abs);
    return { path: resolved.relativePath, result: "deleted" };
  }
  const trash = await trashDirectory(vault.rootReal);
  const destination = path.join(trash, ...resolved.relativePath.split("/"));
  await Deno.mkdir(path.dirname(destination), { recursive: true });
  let target = destination;
  try {
    await Deno.lstat(target);
    const stamp = new Date().toISOString().replaceAll(":", "-");
    const extension = path.posix.extname(resolved.relativePath);
    const stem = extension
      ? destination.slice(0, -extension.length)
      : destination;
    target = `${stem} ${stamp}${extension}`;
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  await Deno.rename(resolved.abs, target);
  return { path: resolved.relativePath, result: "deleted" };
}

async function vaultExists(vaultPath: string): Promise<boolean> {
  try {
    const info = await Deno.stat(vaultPath);
    return info.isDirectory;
  } catch {
    return false;
  }
}

/**
 * Vault folder operations used by the behavior methods.
 *
 * Paths passed to note methods are relative to the vault. `discover` reads
 * Obsidian's registry and can take a substitute reader in tests.
 */
export const vaultFiles = {
  registryPath,
  parseRegistry,
  chooseVault,
  discover,
  open: openVault,
  list: listNotes,
  read: readNote,
  write: writeNote,
  append: appendNote,
  search: searchNotes,
  setProperties: setNoteProperties,
  daily: dailyNote,
  delete: deleteNote,
  formatDaily,
  applyProperties,
};

function targetFrom(args: Target, ctx: Ctx): Target {
  return {
    vaultPath: args.vaultPath ?? ctx.globalArgs.vaultPath,
    vaultName: args.vaultName ?? ctx.globalArgs.vaultName,
  };
}

function noteResource(
  vault: OpenedVault,
  note: NoteFile,
  fetchedAt: string,
): NoteRecord {
  return {
    ...note,
    vaultPath: vault.path,
    vaultName: vault.name,
    fetchedAt,
  };
}

async function stored(ctx: Ctx, spec: string): Promise<StoredRow[]> {
  if (typeof ctx.readModelData !== "function" || !ctx.definition?.name) {
    return [];
  }
  return await ctx.readModelData(ctx.definition.name, spec);
}

/**
 * Local Obsidian vault behavior.
 *
 * `vaults` records every vault in Obsidian's registry. The other methods open
 * one vault and record the note, list, search, or change they produce.
 */
export const behavior = {
  type: "@jamesakeech/obsidian-vault",
  version: "2026.12.16.9",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.16.2",
      description: "Version bump, no schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.3",
      description: "Use the last duplicate frontmatter key. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.4",
      description:
        "Keep blank lines inside frontmatter lists. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.5",
      description:
        "Write daily content when the note already exists. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.6",
      description: "Use the on-disk spelling of a note path. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.7",
      description:
        "Page notes in path order after the full vault scan. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.8",
      description:
        "Move a deleted note into the vault trash. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.9",
      description: "Log each method when it starts. No schema changes",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  checks: {
    vault: {
      description:
        "The configured vault directory or registered vault name can be opened",
      labels: ["live"],
      execute: async (globalArgs: Partial<GlobalArgs> = {}) => {
        if (!globalArgs.vaultPath && !globalArgs.vaultName) {
          return { pass: true };
        }
        try {
          await openVault({
            vaultPath: globalArgs.vaultPath,
            vaultName: globalArgs.vaultName,
          });
          return { pass: true };
        } catch (error) {
          const message = error instanceof Error
            ? error.message
            : String(error);
          return { pass: false, errors: [message] };
        }
      },
    },
  },
  resources: {
    vault: {
      description: "One vault recorded in Obsidian's registry on this machine",
      schema: VaultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    note: {
      description: "One Markdown note read from or written to the vault",
      schema: NoteSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    catalog: {
      description: "Markdown notes listed under a vault folder",
      schema: CatalogSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    search: {
      description: "Lines matching a search of the vault's Markdown notes",
      schema: SearchSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    change: {
      description:
        "Result of the last write, append, property update, or daily-note create",
      schema: ChangeSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    vaults: {
      description:
        "Record every vault in Obsidian's registry on this machine. A missing registry records nothing.",
      arguments: z.object({}),
      execute: async (
        args: { _discover?: () => Promise<DiscoveredVault[]> },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Listing Obsidian vaults");
        const fetchedAt = new Date().toISOString();
        const found = args._discover
          ? await args._discover()
          : (await discover()).vaults;
        const previous = await stored(ctx, "vault");
        const seen = new Set<string>();
        const handles = [];
        for (const vault of found) {
          const name = `vault-${hashKey(vault.path)}`;
          seen.add(name);
          const record: VaultRecord = {
            ...vault,
            exists: await vaultExists(vault.path),
            fetchedAt,
          };
          handles.push(await ctx.writeResource("vault", name, record));
        }
        if (ctx.deleteResource) {
          for (const row of previous) {
            if (!seen.has(row.name)) await ctx.deleteResource(row.name);
          }
        }
        ctx.logger?.info("Recorded {count} Obsidian vault(s)", {
          count: found.length,
        });
        return { dataHandles: handles };
      },
    },
    list: {
      description:
        "Record Markdown notes in the vault, or under one folder. Hidden folders are skipped. The result is sorted by path.",
      arguments: z.object({
        ...TargetFields,
        folder: z.string().optional().describe(
          "Folder relative to the vault. Omit to list the whole vault.",
        ),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).default(
          DEFAULT_LIST_LIMIT,
        )
          .describe("Maximum notes to record."),
      }),
      execute: async (
        args: Target & { folder?: string; limit?: number },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Listing notes");
        const vault = await openVault(targetFrom(args, ctx));
        const listed = await listNotes(
          vault,
          args.folder,
          args.limit ?? DEFAULT_LIST_LIMIT,
        );
        const fetchedAt = new Date().toISOString();
        const record: CatalogRecord = {
          vaultPath: vault.path,
          vaultName: vault.name,
          folder: folderPath(args.folder),
          count: listed.notes.length,
          truncated: listed.truncated,
          notes: listed.notes,
          fetchedAt,
        };
        const handle = await ctx.writeResource(
          "catalog",
          `catalog-${hashKey(`${vault.path}\0${record.folder ?? ""}`)}`,
          record,
        );
        ctx.logger?.info("Listed {count} note(s)", { count: record.count });
        return { dataHandles: [handle] };
      },
    },
    read: {
      description:
        "Record one note, including its body, frontmatter, tags, and wikilinks. Pass a path relative to the vault. The .md suffix is optional.",
      arguments: z.object({
        ...TargetFields,
        file: z.string().min(1).describe("Note path relative to the vault."),
      }),
      execute: async (args: Target & { file: string }, ctx: Ctx) => {
        ctx.logger?.info("Reading note {path}", { path: args.file });
        const vault = await openVault(targetFrom(args, ctx));
        const note = await readNote(vault, args.file);
        const handle = await ctx.writeResource(
          "note",
          `note-${instanceKey(note.path)}`,
          noteResource(vault, note, new Date().toISOString()),
        );
        ctx.logger?.info("Read note {path}", { path: note.path });
        return { dataHandles: [handle] };
      },
    },
    write: {
      description:
        "Create a note or replace it when overwrite is set. Identical content is left untouched. Parent folders are created.",
      arguments: z.object({
        ...TargetFields,
        file: z.string().min(1).describe("Note path relative to the vault."),
        content: z.string().default("").describe(
          "Full note text, including any frontmatter.",
        ),
        overwrite: z.boolean().default(false).describe(
          "Replace an existing note whose text differs.",
        ),
      }),
      execute: async (
        args: Target & { file: string; content?: string; overwrite?: boolean },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Writing note {path}", { path: args.file });
        const vault = await openVault(targetFrom(args, ctx));
        const written = await writeNote(
          vault,
          args.file,
          args.content ?? "",
          args.overwrite ?? false,
        );
        return {
          dataHandles: await writeNoteResult(ctx, vault, written, "write"),
        };
      },
    },
    append: {
      description:
        "Append text to a note, creating the note when it is missing. A second append of the same text is left unchanged.",
      arguments: z.object({
        ...TargetFields,
        file: z.string().min(1).describe("Note path relative to the vault."),
        content: z.string().min(1).describe("Text to append."),
        separator: z.string().default("\n").describe(
          "Text inserted between the note and the appended text. Defaults to a newline.",
        ),
      }),
      execute: async (
        args: Target & { file: string; content: string; separator?: string },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Appending to note {path}", { path: args.file });
        const vault = await openVault(targetFrom(args, ctx));
        const written = await appendNote(
          vault,
          args.file,
          args.content,
          args.separator ?? "\n",
        );
        return {
          dataHandles: await writeNoteResult(ctx, vault, written, "append"),
        };
      },
    },
    search: {
      description:
        "Record lines in Markdown notes that contain the query. Matching is case-insensitive and stays on one line.",
      arguments: z.object({
        ...TargetFields,
        query: z.string().min(1).describe("Text to find. A single line."),
        folder: z.string().optional().describe(
          "Folder relative to the vault. Omit to search the whole vault.",
        ),
        limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).default(
          DEFAULT_SEARCH_LIMIT,
        )
          .describe("Maximum matching lines to record."),
      }),
      execute: async (
        args: Target & { query: string; folder?: string; limit?: number },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Searching notes");
        const vault = await openVault(targetFrom(args, ctx));
        const found = await searchNotes(
          vault,
          args.query,
          args.folder,
          args.limit ?? DEFAULT_SEARCH_LIMIT,
        );
        const record: SearchRecord = {
          vaultPath: vault.path,
          vaultName: vault.name,
          query: args.query.trim(),
          folder: folderPath(args.folder),
          count: found.matches.length,
          truncated: found.truncated,
          skipped: found.skipped,
          matches: found.matches,
          fetchedAt: new Date().toISOString(),
        };
        const handle = await ctx.writeResource(
          "search",
          `search-${
            hashKey(`${vault.path}\0${record.folder ?? ""}\0${record.query}`)
          }`,
          record,
        );
        ctx.logger?.info("Found {count} matching line(s)", {
          count: record.count,
        });
        return { dataHandles: [handle] };
      },
    },
    setProperties: {
      description:
        "Set or remove frontmatter properties and leave the note body in place. Null removes a property. Nested YAML is left unchanged unless removed.",
      arguments: z.object({
        ...TargetFields,
        file: z.string().min(1).describe("Note path relative to the vault."),
        properties: z.record(z.string(), PropertyValueSchema).describe(
          "Property names mapped to strings, numbers, booleans, string lists, or null.",
        ),
      }),
      execute: async (
        args: Target & {
          file: string;
          properties: Record<string, PropertyValue>;
        },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Setting properties on {path}", { path: args.file });
        const vault = await openVault(targetFrom(args, ctx));
        const written = await setNoteProperties(
          vault,
          args.file,
          args.properties,
        );
        return {
          dataHandles: await writeNoteResult(
            ctx,
            vault,
            written,
            "setProperties",
          ),
        };
      },
    },
    daily: {
      description:
        "Record the daily note for a date. The folder and file name come from the Daily notes plugin unless dailyFolder or dailyFormat is set. Pass create to add the note when it is missing.",
      arguments: z.object({
        ...TargetFields,
        date: z.string().optional().describe(
          "Calendar day, YYYY-MM-DD, in this machine's local zone. Defaults to today.",
        ),
        create: z.boolean().default(false).describe(
          "Create the daily note when it does not exist.",
        ),
        content: z.string().optional().describe(
          "Text to use when creating a missing daily note. Overrides the configured template.",
        ),
      }),
      execute: async (
        args: Target & { date?: string; create?: boolean; content?: string },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Opening daily note");
        const vault = await openVault(targetFrom(args, ctx));
        const written = await dailyNote(vault, {
          date: args.date,
          create: args.create ?? false,
          content: args.content,
          dailyFolder: ctx.globalArgs.dailyFolder,
          dailyFormat: ctx.globalArgs.dailyFormat,
        });
        return {
          dataHandles: await writeNoteResult(ctx, vault, written, "daily"),
        };
      },
    },
    delete: {
      description:
        "Move a note into the vault .trash folder. Pass permanent to remove the file. A missing note is left unchanged.",
      arguments: z.object({
        ...TargetFields,
        file: z.string().min(1).describe("Note path relative to the vault."),
        permanent: z.boolean().default(false).describe(
          "Remove the file instead of moving it to .trash.",
        ),
      }),
      execute: async (
        args: Target & { file: string; permanent?: boolean },
        ctx: Ctx,
      ) => {
        ctx.logger?.info("Deleting note {path}", { path: args.file });
        const vault = await openVault(targetFrom(args, ctx));
        const removed = await deleteNote(
          vault,
          args.file,
          args.permanent ?? false,
        );
        const key = instanceKey(removed.path);
        await ctx.deleteResource?.(`note-${key}`);
        const fetchedAt = new Date().toISOString();
        const handle = await ctx.writeResource("change", `change-${key}`, {
          action: "delete",
          path: removed.path,
          result: removed.result,
          vaultPath: vault.path,
          fetchedAt,
        });
        ctx.logger?.info("delete {path}: {result}", {
          path: removed.path,
          result: removed.result,
        });
        return { dataHandles: [handle] };
      },
    },
  },
};

async function writeNoteResult(
  ctx: Ctx,
  vault: OpenedVault,
  written: { note: NoteFile; result: Mutation },
  action: ChangeRecord["action"],
): Promise<Array<{ name: string }>> {
  const fetchedAt = new Date().toISOString();
  const key = instanceKey(written.note.path);
  const noteHandle = await ctx.writeResource(
    "note",
    `note-${key}`,
    noteResource(vault, written.note, fetchedAt),
  );
  const change: ChangeRecord = {
    action,
    path: written.note.path,
    result: written.result,
    vaultPath: vault.path,
    fetchedAt,
  };
  const changeHandle = await ctx.writeResource(
    "change",
    `change-${key}`,
    change,
  );
  ctx.logger?.info("{action} {path}: {result}", {
    action,
    path: written.note.path,
    result: written.result,
  });
  return [noteHandle, changeHandle];
}
