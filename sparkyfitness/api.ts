import { z } from "npm:zod@4.1.12";
import { type SparkyCall, sparkySend, type SparkyTarget } from "./client.ts";
import { nutrition } from "./nutrition.ts";
import { training } from "./training.ts";
import { planning } from "./planning.ts";
import { wellness } from "./wellness.ts";
import { routes } from "./routes.ts";

type Args = Record<string, unknown>;
type Endpoint = readonly [
  SparkyCall["method"],
  string,
  z.ZodType,
  ((args: Args) => Args)?,
];
interface Context {
  globalArgs: SparkyTarget;
  signal?: AbortSignal;
  writeResource(
    spec: string,
    name: string,
    data: Args,
  ): Promise<{ name: string }>;
  deleteResource?: (name: string) => Promise<void>;
}
const file = z.object({
  field: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  base64: z.base64(),
});
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const query = z.record(z.string(), scalar).optional();
const fields = z.record(z.string(), z.unknown());
const pathValue = z.union([z.string().min(1), z.number().int()]);
const rawWrite = {
  body: z.unknown().optional(),
  files: z.array(file).min(1).optional(),
};
const definitions: Record<string, Endpoint> = {
  ...planning,
  ...wellness,
  ...training,
  ...nutrition,
};

export const ApiRecord = z.object({
  method: z.string(),
  route: z.string(),
  status: z.number(),
  id: z.string().nullable(),
  data: z.unknown(),
});
function encode(value: unknown) {
  const text = String(pathValue.parse(value));
  if (text === "." || text === ".." || /[\/\\]/.test(text)) {
    throw Error("Expected one path segment");
  }
  return encodeURIComponent(text);
}
function multipart(files: z.infer<typeof file>[], body: unknown) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields.parse(body ?? {}))) {
    form.append(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  for (const { field, filename, contentType, base64 } of files) {
    form.append(
      field,
      new Blob([Uint8Array.fromBase64(base64)], { type: contentType }),
      filename,
    );
  }
  return form;
}
function snake(args: Args) {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()),
      value,
    ]),
  );
}

function rowId(row: unknown) {
  if (
    row && typeof row === "object" && "id" in row &&
    (typeof row.id === "string" || typeof row.id === "number")
  ) return String(row.id);
  return null;
}
async function keyFor(path: string, id: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([path, id])),
  );
  return "api-" + new Uint8Array(bytes).toHex().slice(0, 32);
}
function endpoint(
  name: string,
  [method, route, schema, map = snake]: Endpoint,
  raw: boolean,
) {
  const read = method === "GET";
  return {
    description: method + " " + route,
    arguments: schema,
    ...(read ? { kind: "read" as const } : {}),
    async execute(input: Args, context: Context) {
      const args = { ...schema.parse(input) as Args };
      const path = route.replace(/:(\w+)/g, (_, key: string) => {
        const value = args[key];
        delete args[key];
        return encode(value);
      });
      const values = raw ? args : map(args);
      const params = raw
        ? values.query
        : read || method === "DELETE"
        ? values
        : undefined;
      const body = raw
        ? values.body
        : read || method === "DELETE"
        ? undefined
        : values;
      const result = await sparkySend({
        ...context.globalArgs,
        signal: context.signal,
      }, {
        method,
        path,
        query: params as SparkyCall["query"],
        acceptFiles: true,
        body: raw && values.files
          ? multipart(z.array(file).parse(values.files), body)
          : body,
      });
      const privateRoute =
        /^\/api\/(admin|auth|identity|external-providers|integrations|withings|chat\/ai-service-settings|chat\/mcp-servers|global-settings|v2\/webhooks)(\/|$)/
          .test(route);
      const spec = privateRoute ? "privateApiRecord" : "apiRecord";
      const payload = result.body;
      const entries = Array.isArray(payload) ? payload : [payload];
      const handles = [];
      const collection = /\/:(?:id|foodId)$/.test(route)
        ? path.slice(0, path.lastIndexOf("/"))
        : path;
      if (method === "DELETE" && /\/:(?:id|foodId)$/.test(route)) {
        await context.deleteResource?.(
          await keyFor(collection, String(input.id ?? input.foodId)),
        );
      }
      for (const [index, data] of (entries.length ? entries : [[]]).entries()) {
        const id = rowId(data);
        const key = id !== null && method !== "DELETE"
          ? await keyFor(collection, id)
          : await keyFor(name, JSON.stringify([path, params, index]));
        handles.push(
          await context.writeResource(spec, key, {
            method: name,
            route,
            status: result.status,
            id,
            data,
          }),
        );
      }
      return { dataHandles: handles };
    },
  };
}

export const apiMethods: Record<string, ReturnType<typeof endpoint>> = {};
const registered = new Set<string>();
for (const line of routes.trim().split("\n")) {
  const [name, verb, route] = line.split(" ");
  const params = Object.fromEntries(
    Array.from(route.matchAll(/:(\w+)/g), (m) => [m[1], pathValue]),
  );
  const schema = z.object({
    ...params,
    query,
    ...(verb === "GET" ? {} : rawWrite),
  });
  registered.add(verb + " " + route);
  apiMethods[name] = endpoint(name, [
    verb as SparkyCall["method"],
    route,
    schema,
  ], true);
}
for (const [name, definition] of Object.entries(definitions)) {
  const [verb, path] = definition;
  if (!registered.has(verb + " " + path)) {
    throw Error(
      "Unknown SparkyFitness route for " + name + ": " + verb + " " + path,
    );
  }
  apiMethods[name] = endpoint(name, definition, false);
}
