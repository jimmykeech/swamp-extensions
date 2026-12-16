# @jamesakeech/dota-2

Read Dota 2 player statistics from the
[OpenDota API](https://docs.opendota.com/). The behavior sends GET requests and
stores the responses as swamp data. The live player count comes from Steam for
app 570.

Public profiles need no key. An OpenDota API key from
<https://www.opendota.com/api-keys> raises the rate limit. Put it in a vault and
reference it with `vault.get`. A Steam Web API key is used only when `player` is
a `steamcommunity.com/id` vanity name.

`player` accepts a Steam32 account id, a SteamID64, or a profile URL from
opendota.com, dotabuff.com, stratz.com, or steamcommunity.com. OpenDota's
account id is the 32-bit id. A 17-digit SteamID64 is converted.

Career win/loss and totals count standard matches. Set `significant=false` to
include Turbo, Ability Draft, and other modes OpenDota marks non-significant.
The default match list is the last 20 games and includes gold, experience, and
damage. A longer list or any filter reads match history, which often omits those
columns.

`stats`, `matches`, `heroes`, and `peers` accept `limit`, `offset`, `date`,
`gameMode`, `lobbyType`, `heroId`, `laneRole`, `significant`, and `win`.
`offset` is how many matches to skip before this window. `date` keeps only
matches from this many days ago through today. `gameMode` is a Dota 2 game mode
id (22 is All Draft, 23 is Turbo, and 2 is Captains Mode). `lobbyType` is a
lobby type id (7 is ranked and 0 is unranked). `heroId` keeps only matches on
that hero. `laneRole` is 1 safe lane, 2 mid, 3 off lane, or 4 jungle. `win` is
true for wins or false for losses.

## Install

```sh
swamp extension pull @jamesakeech/dota-2
```

## Record stats

```sh
swamp model create @jamesakeech/dota-2 dota \
  --global-arg 'apiKey=${{ vault.get("opendota", "API_KEY") }}' \
  --global-arg 'steamApiKey=${{ vault.get("steam", "WEB_API_KEY") }}'

swamp model method run dota population
swamp model method run dota search --input query=Arteezy
swamp model method run dota stats --input player=86745912
swamp model method run dota matches --input player=https://www.opendota.com/players/86745912
swamp model method run dota heroes --input player=86745912
swamp model method run dota peers --input player=86745912
swamp model method run dota match --input matchId=9070284784
```

Both keys are optional. Leave them off for public reads, and add `steamApiKey`
when you pass a vanity name such as `https://steamcommunity.com/id/gaben`.

`stats` stores the medal (`rankName`, for example Divine 5 or Immortal),
leaderboard rank, estimated and computed MMR, win/loss, and per-game averages
for kills, deaths, assists, KDA, gold, experience, last hits, and damage. The
`totals` list keeps every field OpenDota returned.

`matches` writes `matches-<accountId>` plus one `game-<accountId>-<matchId>`
row. Filtered reads use a `history` suffix so they do not replace the recent
list. `heroes` stores every hero in the window, most played first. `peers`
stores the 50 teammates with the most games together. `search` stores the
closest names. Record names are `heroes-<accountId>`,
`peer-<accountId>-<peerId>`, and `search-<query>`.

Re-runs of the same player and window write the same instance names. Each spec
keeps 30 versions.

Optional global arguments are `baseUrl` (default
`https://api.opendota.com/api`), `steamBaseUrl` (default
`https://api.steampowered.com`), `userAgent`, and `requestSpacingMs` (pause
between calls in one run, default 1000).

## Inspect

Use `swamp data list dota` to see records, then
`swamp data get dota <data-name>` to read one. `stats-<accountId>` is the
profile summary. `population-current` is the live player count.

## License

MIT — see [LICENSE.md](LICENSE.md).
