// Run with deno run --allow-read generate_routes.ts /path/to/SparkyFitnessServer > routes.ts
// Extract the Express routes from the pinned server source, including nested routers.
const root = Deno.args[0];
if (!root) throw new Error("Supply a SparkyFitnessServer source directory");
const version =
  JSON.parse(Deno.readTextFileSync(root + "/package.json")).version;
const routes = new Set<string>([
  "GET /api/ping",
  "GET /api/uploads/exercises/:exerciseId/:imageFileName",
  "GET /api/api-docs/json",
]);
function visit(file: string, prefix: string) {
  const source = Deno.readTextFileSync(file).replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const imports = new Map(
    Array.from(
      source.matchAll(/import\s+(\w+)\s+from\s+['"](\.\/.+?)\.js['"]/g),
      (m) => [m[1], m[2]],
    ),
  );
  for (
    const [, path, name] of source.matchAll(
      /(?:app|router)\.use\(\s*['"]([^'"]+)['"],\s*(?:\(req, res, next\) =>\s*)?(\w+)/g,
    )
  ) {
    const child = imports.get(name);
    if (child && /Routes/i.test(name) && (prefix || path.startsWith("/api/"))) {
      visit(
        file.slice(0, file.lastIndexOf("/") + 1) + child + ".ts",
        prefix + path.replace(/\/$/, ""),
      );
    }
  }
  if (!prefix) return;
  for (
    const [, verb, paths] of source.matchAll(
      /(?:router\.(get|post|delete|patch|put)|registerActorScopedCopyRoute)\(\s*(\[[^\]]+\]|['"][^'"]+['"]|path)/g,
    )
  ) {
    if (paths === "path" && file.endsWith("foodEntryRoutes.ts")) continue;
    for (const [, part] of paths.matchAll(/['"]([^'"]+)['"]/g)) {
      routes.add(
        (verb ?? "post").toUpperCase() + " " + prefix + part.replace(/\/$/, ""),
      );
    }
  }
}
visit(root + "/SparkyFitnessServer.ts", "");
const names = new Set<string>();
console.log(
  "// Generated from SparkyFitness v" + version +
    " by generate_routes.ts.\nexport const routes = `",
);
for (
  const route of [...routes].sort((a, b) =>
    a.split(" ")[1].localeCompare(b.split(" ")[1]) || a.localeCompare(b)
  )
) {
  const [verb, path] = route.split(" ");
  const name = "api" + verb[0] + verb.slice(1).toLowerCase() +
    path.slice(5).replace(/:/g, "by-").split(/[^a-zA-Z0-9]+/).map((p) =>
      p.charAt(0).toUpperCase() + p.slice(1)
    ).join("");
  if (names.has(name)) throw Error(route);
  names.add(name);
  console.log(name, route);
}
console.log("`;");
