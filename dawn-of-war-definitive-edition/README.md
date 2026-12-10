# @jamesakeech/dawn-of-war-definitive-edition

Read public multiplayer leaderboards for Warhammer 40,000: Dawn of War —
Definitive Edition from Relic's community API. This package is only the
`dow1-de` title on `dow-api.reliclink.com`. Each Dawn of War release is its own
extension, so installing this one does not install the others.

No Relic account or API key is required. The behavior sends GET requests and
writes the response into swamp data. It does not join a match, submit a score,
or change a ranking.

## Install

```sh
swamp extension pull @jamesakeech/dawn-of-war-definitive-edition
```

## Record a ladder

```sh
swamp model create @jamesakeech/dawn-of-war-definitive-edition dawn-of-war-definitive-edition
swamp model method run dawn-of-war-definitive-edition boards
swamp model method run dawn-of-war-definitive-edition sync --input leaderboardId=1 --input limit=100
```

`boards` stores one `board` per ladder under `board-<id>`, including unranked
custom boards. `sync` looks that id up, then stores a `ladder-<id>` summary and
one `standing` per ranked group under `s-<leaderboardId>-<statGroupId>`. Players
on a team share a standing. Re-runs update those same names. `limit` defaults to
100 and caps at 1000. `pageSize` defaults to 100. When the ladder is longer than
`limit`, the summary and every standing set `truncated` to true.

A ladder with no ranked players still stores the summary, with `rankTotal` 0 and
no standings. Some older Dawn of War: Definitive Edition ladders are empty even
though the catalog answers. Optional global arguments are `baseUrl`,
`userAgent`, and `requestSpacingMs` (the pause between Relic calls, default
200).

## Inspect

Use `swamp data list dawn-of-war-definitive-edition` to see records, then
`swamp data get dawn-of-war-definitive-edition <data-name>` to read one.

## License

MIT — see [LICENSE.md](LICENSE.md).
