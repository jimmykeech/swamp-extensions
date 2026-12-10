# @jamesakeech/counter-strike-2

Read Counter-Strike 2 statistics from Valve's Steam Web API for app 730. The
behavior sends GET requests and stores the responses as swamp data.

`population` and `globals` are public. `maps`, `servers`, `stats`, and
`achievements` need a Steam Web API key from
<https://steamcommunity.com/dev/apikey>. Put that key in a vault and reference
it with `vault.get`. Player stats and achievements are available when the
Steam profile's game details are public.

`maps` reads `ICSGOServers_730/GetGameMapsPlaytime`. Valve documents that
method for the `operation` map group, so an empty result means no operation
maps are aggregated for that interval. Premier rating and per-match history
are outside this Web API.

## Install

```sh
swamp extension pull @jamesakeech/counter-strike-2
```

## Record stats

```sh
swamp model create @jamesakeech/counter-strike-2 cs2 \
  --global-arg 'apiKey=${{ vault.get("steam", "WEB_API_KEY") }}'
swamp model method run cs2 population
swamp model method run cs2 globals
swamp model method run cs2 servers
swamp model method run cs2 maps --input interval=week --input gamemode=competitive
swamp model method run cs2 stats --input player=76561197960287930
swamp model method run cs2 achievements --input player=https://steamcommunity.com/id/gaben
```

`player` accepts a SteamID64, a vanity name, or a `steamcommunity.com` profile
URL. Re-runs write the same instance names (`stats-<steamId>`,
`population-current`, `datacenter-<region>`, and so on). Each spec keeps 30
versions.

`stats` stores lifetime counters (kills, deaths, K/D, headshot rate, accuracy,
matches, per-weapon lines, per-map rounds, and the last match) plus every raw
stat name Valve returned. `servers` stores matchmaking totals, service status,
and one record per datacenter.

Optional global arguments are `baseUrl` (default `https://api.steampowered.com`),
`userAgent`, and `requestSpacingMs` (pause between Steam calls in one run,
default 100).

## Inspect

Use `swamp data list cs2` to see records, then `swamp data get cs2 <data-name>`
to read one.

## License

MIT — see [LICENSE.md](LICENSE.md).
