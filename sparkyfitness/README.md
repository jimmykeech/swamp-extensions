# @jamesakeech/sparkyfitness

Log and query a self-hosted
[SparkyFitness](https://github.com/CodeWithCJ/SparkyFitness) diary through
swamp. The behavior calls the v1.13.2 JSON API for the signed-in user: food
entries, exercise entries, a one-off water amount, and check-in measurements.

Each diary row is stored as its own swamp resource, so later steps and
`swamp data query` can filter it. Library search stores one catalog resource per
match. The API key is a behavior global argument. Put it in a vault and
reference it with `vault.get`. Do not paste the key into a definition.

## Installation

```sh
swamp extension pull @jamesakeech/sparkyfitness
```

Create an API key for the SparkyFitness account, then store it before running a
method that writes. Point `baseUrl` at the server origin, such as
`https://sparkyfitness.example.com`.

```sh
swamp vault put default sparkyfitness-api-key
swamp behavior create @jamesakeech/sparkyfitness sparkyfitness \
  --global-arg baseUrl=https://sparkyfitness.example.com \
  --global-arg 'apiKey=${{ vault.get("default", "sparkyfitness-api-key") }}'
swamp behavior run sparkyfitness searchFoods --input query=oats --json
swamp behavior run sparkyfitness logFood \
  --input foodId=<food-uuid> \
  --input entryDate=2026-12-08 \
  --input mealType=breakfast \
  --input quantity=80 \
  --input unit=g
swamp behavior run sparkyfitness getDiary --input date=2026-12-08 --json
```

`logFood` and `logWater` accept `clientId`, a UUID. Sending the same id again
returns the original row instead of adding another one. `logExercise` always
adds a new diary row. `getDiary` reads that date and writes `diary`,
`foodEntry`, `exerciseEntry`, `waterIntake`, and `checkIn` resources. It does
not delete swamp rows that have disappeared upstream.

```sh
swamp data query 'behavior("sparkyfitness") && specName == "foodEntry" && attributes.entryDate == "2026-12-08"'
```

Writes call `/api/health` and a food search before they run. Skip that live
check with `--skip-check-label live` when the server is unreachable. Reads do
not run the check. A failed write stores nothing.

Meal type is the diary meal name, such as `breakfast`, `lunch`, `dinner`, or
`snacks`. Water is millilitres. Exercise `sets[].duration` is seconds, matching
the SparkyFitness exercise entry API. Check-in numbers are the values the
SparkyFitness check-in form stores.
