/**
 * Reading one controller's whole inventory.
 *
 * Collection is separated from the model so the degradation policy lives in
 * one place. Omada's endpoint set is not uniform: `switch-detail` is missing
 * on older 5.x builds, `wan-status` only answers for a gateway that has one,
 * a site with no APs has no `wlans` collection, and the Open API returns
 * bare arrays for small collections but paged envelopes for large ones. A
 * sync that threw on the first absent endpoint would be useless on half the
 * controllers in the wild.
 *
 * Optional collections therefore distinguish three outcomes rather than
 * collapsing failure into an empty list. A successful read — including a
 * genuine empty list — is the new truth for drift. A skipped collection
 * (`includePorts` / `includeSsids` false) and a failed read are unread: they
 * keep the previous instance names so drift does not report those objects as
 * removed, and the empty set does not become the next baseline. The device
 * list cannot degrade at all — without it there is no inventory, and an empty
 * one would be a lie. Authentication and the site list are the same.
 *
 * @module
 */
import {
  fetchOmadacId,
  OmadaError,
  OpenApiSession,
  type TransportOptions,
  WebApiSession,
} from "./client.ts";
import { apiMac, arr, num, type Raw, str } from "./map.ts";
import { type GlobalArgs, withDefaults } from "./schemas.ts";

/** Structured warning sink, satisfied by swamp's logger. */
export type Warn = (message: string, props?: Record<string, unknown>) => void;

/** Live sessions against one controller. */
export interface Sessions {
  /** The mandatory northbound session; every read and write goes through it. */
  openApi: OpenApiSession;
  /** Present only when web credentials were supplied and accepted. */
  webApi: WebApiSession | null;
  /** Controller id, discovered or configured. */
  omadacId: string;
  /** Controller version; empty when `omadacId` was configured explicitly. */
  controllerVersion: string;
  /** Release both transports' TLS clients. */
  close: () => void;
}

/**
 * How a tracked collection was produced.
 *
 * `read` is a completed list, including a genuine empty one. `skipped` means
 * the caller asked not to collect it. `failed` means the endpoint was
 * attempted and unread. Only `read` may treat missing names as disappeared.
 */
export type CollectionReadState = "read" | "skipped" | "failed";

/** A list plus the outcome that produced it. */
export interface Collected<T> {
  /** `read`, `skipped`, or `failed` — see `resolveTrackedKind`. */
  state: CollectionReadState;
  /** Items obtained; empty when skipped, failed, or genuinely empty. */
  items: T[];
}

/** Resource kinds whose instance names are stored on the drift baseline. */
export const TRACKED_KINDS = [
  "device",
  "site",
  "switchPort",
  "wan",
  "ssid",
] as const;

/** One kind recorded in `controller.trackedInstances`. */
export type TrackedKind = typeof TRACKED_KINDS[number];

/** Per-kind collection outcome for one sync. */
export type KindReadStates = Record<TrackedKind, CollectionReadState>;

/** Instance-name prefix written by `instanceName` for each tracked kind. */
const TRACKED_NAME_SPEC: Record<TrackedKind, string> = {
  device: "device",
  site: "site",
  switchPort: "port",
  wan: "wan",
  ssid: "ssid",
};

/** Everything read for one site. */
export interface SiteBundle {
  /** Raw device records, one per adopted AP, switch and gateway. */
  devices: Raw[];
  /** Raw client records; empty when clients were not requested. */
  clients: Raw[];
  /** Switch ports, or unread when skipped or the read failed. */
  ports: Collected<Raw>;
  /** WAN entries keyed by the gateway they belong to. */
  wans: Collected<{ parent: { mac: string; name: string }; entries: Raw[] }>;
  /** SSID entries paired with the WLAN group id they came from. */
  ssids: Collected<{ wlanId: string; entry: Raw }>;
  /** Site-wide LED override; null when the controller does not report one. */
  ledEnabled: boolean | null;
  /** Site PoE draw in watts; null when no switch reports it. */
  poeConsumptionW: number | null;
}

/**
 * Kind encoded in a tracked instance name (`device-…`, `port-…`, …).
 *
 * `instanceName` prefixes the spec and may return the spec alone when the
 * rest of the slug is empty, so both `port` and `port-aabb-3` match.
 */
export function trackedKindFromName(name: string): TrackedKind | undefined {
  for (const kind of TRACKED_KINDS) {
    const spec = TRACKED_NAME_SPEC[kind];
    if (name === spec || name.startsWith(`${spec}-`)) return kind;
  }
  return undefined;
}

/**
 * Collapse per-site outcomes for one kind.
 *
 * A failed read on any site makes the kind unread, so a partial outage cannot
 * report the unread site's objects as gone. Skip wins over a successful read
 * for the same reason — `includePorts: false` is controller-wide.
 */
export function combineCollectionStates(
  states: CollectionReadState[],
): CollectionReadState {
  if (states.includes("failed")) return "failed";
  if (states.includes("skipped")) return "skipped";
  return "read";
}

/**
 * Decide the next baseline and the disappeared set for one tracked kind.
 *
 * A successful read — including a real empty list — is the new truth. A
 * skipped or failed collection keeps previous names and reports none of them
 * as disappeared; names observed this run are still recorded so a partial
 * WAN read does not drop the gateways that answered.
 */
export function resolveTrackedKind(
  state: CollectionReadState,
  previousNames: string[],
  currentNames: string[],
): { baselineNames: string[]; disappeared: string[] } {
  const current = [...new Set(currentNames)];
  if (state === "read") {
    const seen = new Set(current);
    return {
      baselineNames: [...current].sort(),
      disappeared: previousNames.filter((name) => !seen.has(name)).sort(),
    };
  }
  const seen = new Set(previousNames);
  const baseline = [...previousNames];
  for (const name of current) {
    if (!seen.has(name)) {
      seen.add(name);
      baseline.push(name);
    }
  }
  return { baselineNames: baseline.sort(), disappeared: [] };
}

/**
 * Fold per-kind outcomes into the next `trackedInstances` list and the names
 * that must not count as disappeared this sync.
 */
export function reconcileTrackedBaseline(
  previousNames: string[],
  currentNames: string[],
  states: KindReadStates,
): { nextBaseline: string[]; retain: string[] } {
  const currentByKind: Record<string, string[]> = {};
  for (const name of currentNames) {
    const kind = trackedKindFromName(name);
    if (kind === undefined) continue;
    (currentByKind[kind] ??= []).push(name);
  }
  const previousByKind: Record<string, string[]> = {};
  const unknown: string[] = [];
  for (const name of previousNames) {
    const kind = trackedKindFromName(name);
    if (kind === undefined) {
      unknown.push(name);
      continue;
    }
    (previousByKind[kind] ??= []).push(name);
  }
  const next: string[] = [...unknown];
  const retain: string[] = [...unknown];
  for (const kind of TRACKED_KINDS) {
    const previousOfKind = previousByKind[kind] ?? [];
    const resolved = resolveTrackedKind(
      states[kind],
      previousOfKind,
      currentByKind[kind] ?? [],
    );
    next.push(...resolved.baselineNames);
    if (states[kind] !== "read") retain.push(...previousOfKind);
  }
  return {
    nextBaseline: [...new Set(next)].sort(),
    retain: [...new Set(retain)].sort(),
  };
}

/** Build the transport options shared by both sessions. */
function transportOptions(g: GlobalArgs): TransportOptions {
  return {
    baseUrl: g.baseUrl,
    requestTimeoutSec: g.requestTimeoutSec,
    caCertPem: g.caCertPem,
  };
}

/**
 * Establish whichever sessions the supplied credentials allow.
 *
 * The Open API session is mandatory — it is the read path for everything the
 * extension reports. The web session is opened only when both a username and
 * a password are present, and a failure to open it is a warning rather than
 * an error: it exists to add optional detail, so losing it should degrade the
 * sync, not fail it.
 */
export async function openSessions(
  rawArgs: GlobalArgs,
  warn: Warn,
): Promise<Sessions> {
  // Checks receive unparsed global args, so defaults are not applied for us.
  const g = withDefaults(rawArgs);
  const opts = transportOptions(g);

  if (!g.clientId || !g.clientSecret) {
    throw new OmadaError(
      "no Open API credentials — set `clientId` and `clientSecret` from an " +
        "application created under Settings > Platform Integration > Open API",
      { path: "/openapi/authorize/token" },
    );
  }

  let omadacId = g.omadacId ?? "";
  let controllerVersion = "";
  if (omadacId === "") {
    const info = await fetchOmadacId(opts);
    omadacId = info.omadacId;
    controllerVersion = info.controllerVersion;
  }

  const openApi = new OpenApiSession(
    opts,
    { clientId: g.clientId, clientSecret: g.clientSecret },
    omadacId,
  );
  try {
    await openApi.login();
  } catch (err) {
    openApi.close();
    throw err;
  }

  let webApi: WebApiSession | null = null;
  if (g.username && g.password) {
    const candidate = new WebApiSession(
      opts,
      { username: g.username, password: g.password },
      omadacId,
    );
    try {
      await candidate.login();
      webApi = candidate;
    } catch (err) {
      candidate.close();
      warn(
        "web API login failed — continuing with Open API only. {reason}",
        { reason: err instanceof Error ? err.message : String(err) },
      );
    }
  }

  return {
    openApi,
    webApi,
    omadacId,
    controllerVersion,
    close: () => {
      openApi.close();
      webApi?.close();
    },
  };
}

/**
 * Read an optional collection, degrading to nothing on failure.
 *
 * Every collection goes through the paginated path, including the ones that
 * answer with a bare array. Which endpoints *require* `page` is not knowable
 * from the shape they return: on controller 6.x `/wireless-network/wlans`
 * answers fine without it and `/wireless-network/wlans/{id}/ssids` returns a
 * bare HTTP 400, and the same split exists between `switch-detail` and
 * `/devices`. Since `listAll` returns a bare array untouched and the
 * array-returning endpoints all tolerate the extra query parameters, sending
 * them unconditionally is the one behaviour that works everywhere — and it
 * removes a class of bug where a 400 reads as "this site has no SSIDs".
 *
 * Clients and PoE usage still degrade to an empty list: they are not stored
 * on the drift baseline, so an unread empty cannot be mistaken for objects
 * that disappeared.
 */
async function optional(
  session: OpenApiSession,
  path: string,
  label: string,
  warn: Warn,
  opts: {
    query?: Record<string, string | number | undefined>;
    apiVersion?: "v1" | "v2";
  } = {},
): Promise<Raw[]> {
  try {
    return await session.listAll<Raw>(path, {
      query: opts.query,
      apiVersion: opts.apiVersion,
    });
  } catch (err) {
    warn("could not read {label} — reporting none. {reason}", {
      label,
      reason: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Read a tracked collection, marking failure as unread rather than empty.
 *
 * The warning names the endpoint, because the common cause is a controller
 * build that never had it — and "this switch's ports were not read" must
 * never look like "this switch has no ports".
 */
async function tryList(
  session: OpenApiSession,
  path: string,
  label: string,
  warn: Warn,
  opts: {
    query?: Record<string, string | number | undefined>;
    apiVersion?: "v1" | "v2";
  } = {},
): Promise<Collected<Raw>> {
  try {
    return {
      state: "read",
      items: await session.listAll<Raw>(path, {
        query: opts.query,
        apiVersion: opts.apiVersion,
      }),
    };
  } catch (err) {
    warn("could not read {label} — leaving unread. {reason}", {
      label,
      reason: err instanceof Error ? err.message : String(err),
    });
    return { state: "failed", items: [] };
  }
}

/** Read a single object endpoint, degrading to null on failure. */
async function optionalOne(
  session: OpenApiSession,
  path: string,
  label: string,
  warn: Warn,
  opts: { apiVersion?: "v1" | "v2" } = {},
): Promise<Raw | null> {
  const outcome = await session.call("GET", path, {
    apiVersion: opts.apiVersion,
  });
  if (!outcome.ok) {
    warn("could not read {label} — skipping. {reason}", {
      label,
      reason: outcome.message,
    });
    return null;
  }
  const result = (outcome.body as { result?: unknown })?.result;
  return result !== null && typeof result === "object" && !Array.isArray(result)
    ? result as Raw
    : null;
}

/**
 * List the sites this controller manages, honouring `siteFilter`.
 *
 * A filter that matches nothing throws rather than syncing zero sites: it is
 * almost always a typo in a site name, and an empty-but-successful sync would
 * quietly wipe the previous inventory's drift baseline.
 */
export async function listSites(
  session: OpenApiSession,
  filter: string[],
): Promise<Raw[]> {
  const sites = await session.listAll<Raw>("/sites");
  if (filter.length === 0) return sites;

  const wanted = new Set(filter.map((f) => f.toLowerCase()));
  const matched = sites.filter((s) => wanted.has(str(s, "name").toLowerCase()));
  if (matched.length === 0) {
    const available = sites.map((s) => str(s, "name")).sort().join(", ");
    throw new OmadaError(
      `siteFilter matched no sites. Available: ${available || "(none)"}`,
      { path: "/sites" },
    );
  }
  return matched;
}

/** Read everything the extension reports for one site. */
export async function collectSite(
  session: OpenApiSession,
  siteId: string,
  siteName: string,
  opts: {
    includeClients: boolean;
    includePorts: boolean;
    includeSsids: boolean;
  },
  warn: Warn,
): Promise<SiteBundle> {
  const base = `/sites/${siteId}`;

  // Devices are read first and unconditionally: the port, WAN and SSID reads
  // are all scoped to a device or a WLAN group discovered here. A failed
  // device list fails the sync — reporting none would look like every AP,
  // switch and gateway was unadopted, and that empty set would become the
  // next drift baseline.
  //
  // `page` is mandatory here — controller 6.x answers a request without it
  // with a bare HTTP 400 carrying no Omada envelope at all, which reads as
  // "site has no devices" rather than as the malformed request it is.
  const devices = await session.listAll<Raw>(`${base}/devices`);

  // Clients live on v1. Controller 6.x answers `/openapi/v2/.../clients` with
  // 405 Method Not Allowed; only older builds exposed the v2 spelling.
  const clients = opts.includeClients
    ? await optional(
      session,
      `${base}/clients`,
      `clients for site ${siteName}`,
      warn,
    )
    : [];

  // `poe-info` is the port source rather than `switch-detail`, despite the
  // PoE-centric name: it returns one self-describing row per physical port
  // (all 28 on a 24-port switch, SFP cages included) carrying the switch's own
  // MAC and name, admin state, PoE capability and draw, and a nested
  // `portStatus` with link, speed, duplex and byte counters. `switch-detail`
  // returns one row per *switch* with no port list at all on 6.x, so it cannot
  // answer "is port 5 still powered".
  let ports: Collected<Raw>;
  if (!opts.includePorts) {
    ports = { state: "skipped", items: [] };
  } else if (!devices.some((d) => str(d, "type").toLowerCase() === "switch")) {
    ports = { state: "read", items: [] };
  } else {
    ports = await tryList(
      session,
      `${base}/switches/ports/poe-info`,
      `switch ports for site ${siteName}`,
      warn,
    );
  }

  const wanItems: Array<
    { parent: { mac: string; name: string }; entries: Raw[] }
  > = [];
  let wanFailed = false;
  for (const gw of devices) {
    if (str(gw, "type").toLowerCase() !== "gateway") continue;
    const mac = str(gw, "mac");
    const status = await optionalOne(
      session,
      `${base}/gateways/${apiMac(mac)}/wan-status`,
      `WAN status for gateway ${str(gw, "name") || mac}`,
      warn,
    );
    if (status === null) {
      wanFailed = true;
      continue;
    }
    // The payload is either a list of ports or a single port object.
    const entries = arr(status, "portStats", "wanPortStats", "portList");
    wanItems.push({
      parent: { mac, name: str(gw, "name") },
      entries: entries.length > 0 ? entries : [status],
    });
  }
  const wans: Collected<(typeof wanItems)[number]> = {
    state: wanFailed ? "failed" : "read",
    items: wanItems,
  };

  const ssidItems: Array<{ wlanId: string; entry: Raw }> = [];
  let ssids: Collected<(typeof ssidItems)[number]>;
  if (!opts.includeSsids) {
    ssids = { state: "skipped", items: [] };
  } else {
    const wlans = await tryList(
      session,
      `${base}/wireless-network/wlans`,
      `WLAN groups for site ${siteName}`,
      warn,
    );
    let ssidState: CollectionReadState = wlans.state;
    if (wlans.state === "read") {
      for (const wlan of wlans.items) {
        const wlanId = str(wlan, "id", "wlanId");
        if (wlanId === "") continue;
        const entries = await tryList(
          session,
          `${base}/wireless-network/wlans/${wlanId}/ssids`,
          `SSIDs in WLAN group ${str(wlan, "name") || wlanId}`,
          warn,
        );
        if (entries.state === "failed") ssidState = "failed";
        for (const entry of entries.items) ssidItems.push({ wlanId, entry });
      }
    }
    ssids = { state: ssidState, items: ssidItems };
  }

  const led = await optionalOne(
    session,
    `${base}/led`,
    `LED setting for site ${siteName}`,
    warn,
  );
  const ledValue = led === null ? null : led.enable;
  const ledEnabled = typeof ledValue === "boolean"
    ? ledValue
    : typeof ledValue === "number"
    ? ledValue !== 0
    : null;

  // `poe-usage` returns a bare array with one entry per PoE-capable switch,
  // each reporting its own `totalPowerUsed` — there is no site-wide total to
  // read, so the site figure is the sum. Null when nothing reported, so "no
  // PoE switches" stays distinguishable from "drawing zero watts".
  const poeRows = await optional(
    session,
    `${base}/dashboard/poe-usage`,
    `PoE usage for site ${siteName}`,
    warn,
  );
  let poeConsumptionW: number | null = null;
  for (const row of poeRows) {
    const used = num(row, ["totalPowerUsed", "totalPower"]);
    if (used !== null) poeConsumptionW = (poeConsumptionW ?? 0) + used;
  }

  return { devices, clients, ports, wans, ssids, ledEnabled, poeConsumptionW };
}
