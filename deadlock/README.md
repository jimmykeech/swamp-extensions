# @jamesakeech/deadlock

Read [Deadlock](https://store.steampowered.com/app/1422450) stats from the
community [Deadlock API](https://api.deadlock-api.com) (`api.deadlock-api.com`).
That API is not run by Valve. The behavior only sends GET requests. It does not
create matches or change an account.

Public reads need no key. Set the optional `apiKey` global argument (from a
vault) when you have a Deadlock API key; it is sent as `X-API-KEY` and only
raises the shared rate limit.

Account ids are the 32-bit Steam account id, not a SteamID64. Subtract
`76561197960265728` from the number in a `/profiles/` URL to get one.

## Install

From this checkout:

```sh
swamp extension source add ./deadlock
```

After it is published:

```sh
swamp extension pull @jamesakeech/deadlock
```

## Pull stats

```sh
swamp model create @jamesakeech/deadlock deadlock
swamp model method run deadlock lookup --input query=YourName --input limit=5
swamp model method run deadlock sync --input accountId=ACCOUNT
swamp model method run deadlock gameStats
swamp model method run deadlock leaderboard --input region=Oceania --input limit=25
```

`lookup` stores one `player` per Steam profile and a `search` summary.
`truncated` is true when the name search had more hits than `limit`. Friend
lists are not stored.

`sync` stores, for each account (at most eight):

- `player-<id>` when Steam has a profile
- `stats-<id>` with rank, summed hero stats, and whether the match list was cut
- `hero-stat-<id>-<heroId>` per hero (`matches` id lists from the API are dropped)
- `match-<id>-<matchId>` for the newest matching matches

The default filter is normal games that are ranked or unranked. Player hero
stats are lifetime inside that filter. Population `gameStats` uses the API's
trailing 30 days unless you pass `minUnixTimestamp` or `maxUnixTimestamp`.
`matchLimit` defaults to 20 and caps at 100. A shorter re-run deletes that
account's hero rows and matches that are no longer in the pull.

`gameStats` stores `game-<filter>-<bucket>` averages and `meta-<filter>-<heroId>`
win rates. `leaderboard` stores `lb-<region>-all` (or `lb-<region>-<heroId>`)
plus one `standing` per row. `possibleAccountIds` is guessed from the persona
name and can be the wrong account. `heroes` and `ranks` store the catalogs those
names come from.

Regions are `Europe`, `Asia`, `NAmerica`, `SAmerica`, and `Oceania`.

## Inspect

`swamp data list deadlock` lists records. Read one with
`swamp data get deadlock <data-name>`.

## License

MIT — see [LICENSE.md](LICENSE.md).
